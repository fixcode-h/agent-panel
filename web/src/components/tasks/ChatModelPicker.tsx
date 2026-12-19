import { agentRun, cliSettings, defaultSettings } from '@shared/settings'
import { CliSettings } from '@shared/settings-schema'
import { getCli, type CliDefinition } from '@shared/clis'
import { apiModelIdFor } from '@shared/accounts'
import { useModelName } from '@/lib/model-name'
import { useData } from '@/lib/data'
import { useCliDef } from '@/lib/cli-models'
import { cliColor, modelEfforts } from '@/lib/cli-style'
import { RunPicker } from '@/components/ui/run-picker'
import { modelOptions } from '@/components/agents/ModelSelect'
import { t } from '@shared/i18n'
import type { Agent, Task, TaskMessage } from '@shared/schema'
import { withTaskModel } from '@shared/tasks/run'
import { effectiveFast, fastAvailable } from '@shared/tasks/fast'
import { api } from '@/lib/api'
import { toast } from '@/lib/toast'
import { useAgentView } from '@/lib/agent-view'
import type { Author } from './Messages'

export type ChatRun = { cli: string; model: string; effort: string }

/** 对话用的角色里决定 CLI、模型和强度的那几项（角色本身或它的副本） */
export type RunRole = { cli: string; model: string; effort: string; name: string }

/**
 * 对话用的 CLI、模型和思考强度，空值换成实际会用的默认值：
 * 用角色时默认是角色的设置（和服务端 withTaskModel 同一个规则：换到角色以外的 CLI，模型、强度回到那个 CLI 的默认；
 * 跟随默认 CLI 的角色对哪个 CLI 都按角色的档位算）。不用角色时 CLI 默认是设置里的默认 CLI，
 * 模型、思考强度先取这个 CLI 设置里的默认，没设置时取 CLI 自己标的默认模型和这个模型的默认强度，下拉里总是显示真实的值。
 * fromRole：现在的 CLI 下默认值是角色给的（下拉里标「（角色）」）
 */
export function useChatRun(pick: ChatRun, role?: RunRole) {
  const { settings, clis } = useData()
  const s = settings ?? defaultSettings()
  // 只列能用的：装好了而且没在设置里停用
  const usable = clis.filter((c) => c.installed && c.enabled)
  const fallbackCli = (usable.find((c) => c.isDefault) ?? usable[0])?.id ?? ''
  const roleCli = role ? agentRun(role, s).cli : ''
  const defCli = usable.some((c) => c.id === roleCli) ? roleCli : fallbackCli
  const cli = usable.some((c) => c.id === pick.cli) ? pick.cli : defCli
  const def = useCliDef(cli || undefined)
  const fromRole = !!role && (!role.cli || role.cli === cli)
  const base = agentRun(fromRole ? { ...role!, cli } : { cli, model: '', effort: '' }, s)
  const cs = cliSettings(s, cli)
  const picked = apiModelIdFor(pick.model, getCli(cli)?.auth, cs.api)
  const defModel = base.model || def?.models.find((m) => m.isDefault)?.id || def?.models[0]?.id || ''
  // API 方式只认 API 里配的模型：任务里以前存的模型不在列表里时回到默认
  const model = def?.apiMode && picked && !def.models.some((m) => m.id === picked) ? defModel : picked || defModel
  const efforts = def ? modelEfforts(def, model) : []
  const defEffort = def ? effortDefault(def, model, model === defModel ? base.effort : '') : ''
  // 换成别的模型后旧强度可能不适用（CLI 会直接报错退出），回到这个模型的默认
  const effort = efforts.some((e) => e.id === pick.effort) ? pick.effort : defEffort
  const fast = fastState(def, model, cs.options.fast)
  return { usable, defCli, cli, def, defModel, defEffort, fromRole, fast, run: { cli, model, effort } }
}

/**
 * 快速模式开不开得了、现在开没开（和服务端 launch-options.ts 的 runFast 同一套规则）：
 * CLI 定义里没有、API 方式、模型列表读到了却没标支持，都开不了，reason 写给悬停提示
 */
function fastState(def: CliDefinition | undefined, model: string, setting: unknown) {
  const defines = !!def?.options?.some((o) => o.id === 'fast')
  const hit = def?.models.find((m) => m.id === model)
  const available = fastAvailable({
    defines,
    auth: def?.apiMode ? 'api' : undefined,
    model: { known: !!def?.modelsRead && !!hit, fast: hit?.fast },
  })
  const reason = !defines
    ? t('{cli} 没有快速模式', { cli: def?.name ?? '' })
    : def?.apiMode
      ? t('用 API 方式时没有快速通道，账号登录才能开')
      : t('这个模型不支持快速模式')
  return {
    on: effectiveFast(setting, available),
    available,
    reason,
    note: hit?.fast?.note,
  }
}

/** 模型的默认思考强度：CLI 设置里的、模型自己标的，都没有时取中间那档（只看这个模型支持的） */
function effortDefault(def: CliDefinition, model: string, configured: string) {
  const ids = modelEfforts(def, model).map((e) => e.id)
  if (!ids.length) return ''
  const own = def.models.find((m) => m.id === model)?.defaultEffort
  for (const e of [configured, own, 'medium']) if (e && ids.includes(e)) return e
  return ids[Math.floor(ids.length / 2)]
}

/**
 * 对话里一条回复的署名：CLI 名字，模型和思考强度（没记模型时是 CLI 自己的默认模型）。
 * 传了 role（用角色的对话）：名字和图标用角色的，CLI、模型、强度仍按这一轮实际跑的写，
 * 对话里换过 Agent / 模型时回复头跟着显示换过的（用户 2026-12-18：角色配的是 Claude，实际在跑 Codex，回复头却写角色的模型）
 */
export function useRunAuthor(run: ChatRun | undefined, role?: { name: string; icon?: string }): Author | undefined {
  const def = useCliDef(run?.cli || undefined)
  const modelName = useModelName()
  if (!run || !def) return undefined
  // 配了映射的显示映射到的模型
  const model = modelName(run.model || def.models.find((m) => m.isDefault)?.id || '', def.id)
  return {
    name: role?.name ?? def.name,
    cli: def.id,
    icon: role?.icon ?? 'sparkles',
    model: model || undefined,
    // 强度只显示 CLI 的英文取值
    effort: run.effort || undefined,
  }
}

/** 回复署名要用到的对话字段：对话自己换过的 CLI / 模型 / 强度（和服务端 withTaskModel 同一套） */
type RunTask = Pick<Task, 'mode' | 'agentId'> & Partial<Pick<Task, 'cli' | 'model' | 'effort' | 'sessionCli'>>

/**
 * 角色说的回复的署名（回复头、吸顶头、还没输出时的占位共用这一个）：
 * 这条回复记了实际用的 CLI / 模型 / 强度（对话里的回复都记，runner.ts 的 run）就照记的写；
 * 没记的（工作流节点、旧消息）按对话现在的选择算（withTaskModel），再没有才是角色自己的配置
 */
export function useAgentAuthor(task?: RunTask) {
  const { modelOf } = useAgentView()
  const effortOf = useEffortOf()
  return (a: Agent, m?: Pick<TaskMessage, 'run'>): Author => {
    const r = m?.run
      ? { ...a, cli: m.run.cli, model: m.run.model, effort: m.run.effort }
      : task
        ? withTaskModel(a, task)
        : a
    return {
      name: a.name,
      cli: r.cli,
      icon: a.icon,
      model: modelOf(r),
      effort: effortOf(r) || undefined,
      fast: m?.run?.fast,
    }
  }
}

/**
 * 对话时选 Agent、模型、思考强度和快速模式，合成一个按钮（照 Codex 的选择器，用户 2026-12-18 选的 E3，组件见 ui/run-picker.tsx）。
 * 传了 role（用角色的对话）：空值 = 跟随角色；和角色不一样的那段前有个强调色小点，卡片右上角「回到默认」一点回到角色的设置
 * （用户 2026-12-11：角色只在开始时选，Agent、模型、强度随时能换）。新建对话、对话页、Chat 页共用这一份。
 * className 换掉外面那层的排法：新建对话的输入框传 contents，按钮直接排进工具条那一行
 */
export function ChatModelPicker({
  value,
  onChange,
  className,
  role,
}: {
  value: ChatRun
  onChange: (v: ChatRun) => void
  className?: string
  /** 对话用的角色：传了就按角色的设置当默认，见 useChatRun */
  role?: RunRole
}) {
  const { settings, setSettings } = useData()
  const { usable, defCli, cli, def, defModel, defEffort, fast, run } = useChatRun(value, role)
  const modelName = useModelName()
  if (!usable.length) return <span className="px-2 text-footnote text-subtle">{t('没有可用的 Agent')}</span>
  // 用角色时角色的 CLI 那一项存空值（跟随角色）；不用角色时照旧存 CLI id，对话定下 CLI 后不再跟着默认 CLI 变
  const pinCli = role ? value.cli : cli
  const authOf = (id: string) => ((settings?.clis[id]?.authMode ?? 'account') === 'api' ? t('API') : t('账号登录'))
  const mark = (name: string) => (role ? t('{name}（角色）', { name }) : t('{name}（默认）', { name }))
  const models = def
    ? modelOptions(def, { defaultValue: defModel, extra: [run.model], name: (m) => modelName(m, def.id) }).map((o) =>
        o.value === '' ? { ...o, label: mark(modelName(defModel, def.id)) } : o,
      )
    : []
  const modelValue = run.model === defModel ? '' : run.model
  const changedCli = !!role && cli !== defCli
  const changedModel = !!role && modelValue !== ''
  // 「回到默认」：用角色时回到角色的设置（快速模式回到跟随设置），不用角色时 CLI 不动、模型强度回到这个 CLI 的默认
  const dirty = changedCli || modelValue !== '' || run.effort !== defEffort
  const steps = def
    ? modelEfforts(def, run.model).map((e) => ({
        id: e.id,
        label: def.efforts.find((x) => x.id === e.id)?.label ?? e.id,
      }))
    : []
  const name = getCli(cli)?.name ?? cli
  // 闪电改的是这个 CLI 设置里的「快速模式」（和 Codex、Claude Code 自己的 /fast 一样跟着 CLI 走，设置 → Agent 里是同一个开关），
  // 用这个 CLI 的对话都跟着变，下一轮回复开始生效
  const toggleFast = async () => {
    if (!settings) return
    const cur = CliSettings.parse(settings.clis[cli] ?? {})
    try {
      setSettings(
        await api.saveSettings({
          ...settings,
          clis: { ...settings.clis, [cli]: { ...cur, options: { ...cur.options, fast: !fast.on } } },
        }),
      )
    } catch (e) {
      toast.error((e as Error).message)
    }
  }
  return (
    <div className={className ?? 'flex min-w-0 items-center'}>
      <RunPicker
        aria={t('对话用的 Agent 和模型')}
        title={[
          role ? t('对话用的 Agent、模型和思考强度（默认跟随角色，随时能换）') : t('对话用的 Agent、模型和思考强度'),
          `${name} / ${modelName(run.model, def?.id)}${run.effort ? ` · ${run.effort}` : ''}${fast.on ? ` · ${t('快速')}` : ''}`,
        ].join('\n')}
        parts={[
          {
            key: 'cli',
            label: name,
            title: t('Agent'),
            dot: cliColor(cli),
            changed: changedCli,
            value: role && cli === defCli ? '' : cli,
            options: usable.map((c) => ({
              value: role && c.id === defCli ? '' : c.id,
              label: c.id === defCli ? mark(c.name) : c.name,
              dot: cliColor(c.id),
              hint: authOf(c.id),
            })),
            // 换了 CLI，模型和思考强度回到那个 CLI 的默认（是角色的 CLI 就回到角色的）
            onChange: (c) => onChange({ ...value, cli: c, model: '', effort: '' }),
            note: t('换 Agent 后模型和强度回到它的默认；快速模式只有账号登录、支持的模型能开'),
          },
          ...(models.length
            ? [
                {
                  key: 'model',
                  label: shortModel(modelName(run.model, def?.id)),
                  title: t('模型'),
                  changed: changedModel,
                  value: modelValue,
                  options: models,
                  // 换了模型，思考强度回到这个模型的默认
                  onChange: (m: string) => onChange({ ...value, cli: pinCli, model: m, effort: '' }),
                },
              ]
            : []),
        ]}
        steps={steps}
        step={run.effort}
        onStep={(e) => onChange({ ...value, cli: pinCli, effort: e === defEffort ? '' : e })}
        fast={
          def?.options?.some((o) => o.id === 'fast')
            ? {
                ...fast,
                onToggle: () => void toggleFast(),
              }
            : undefined
        }
        reset={
          dirty
            ? {
                label: role ? t('跟随角色「{name}」', { name: role.name }) : t('回到 {cli} 的默认', { cli: name }),
                onReset: () => onChange({ cli: role ? '' : cli, model: '', effort: '' }),
              }
            : undefined
        }
      />
    </div>
  )
}

/** 角色实际用的思考强度（英文档位 id）：回复头「· 模型 · 强度」用，和执行时同一个取值（agentRun） */
export function useEffortOf() {
  const { settings } = useData()
  const s = settings ?? defaultSettings()
  return (a: { cli: string; model: string; effort?: string }) => {
    const r = agentRun(a, s)
    // 和输入框上的模型按钮一致：强度写英文档位 id
    return effortShort(r.effort)
  }
}

/** 按钮上的模型名只留最后一个「/」后面那段（deepseek/deepseek-v4-flash → deepseek-v4-flash），完整的在悬停和列表里 */
const shortModel = (name: string) => name.slice(name.lastIndexOf('/') + 1) || name

/** 强度在按钮上的写法：用英文档位 id（low / medium / high…），比中文档位名短，各 CLI 的叫法也一致 */
const effortShort = (id: string) => id
