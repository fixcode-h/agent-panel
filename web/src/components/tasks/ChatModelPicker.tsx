import { Brain } from 'lucide-react'
import { agentRun, cliSettings, defaultSettings } from '@shared/settings'
import { getCli, isOffEffort, type CliDefinition } from '@shared/clis'
import { apiModelIdFor } from '@shared/accounts'
import { useModelName } from '@/lib/model-name'
import { useData } from '@/lib/data'
import { useCliDef } from '@/lib/cli-models'
import { cliColor, defaultEffortOptions, effortValue, modelEfforts } from '@/lib/cli-style'
import { cn } from '@/lib/utils'
import { ChipSelect } from '@/components/ui/chip-select'
import { modelOptions } from '@/components/agents/ModelSelect'
import { t } from '@shared/i18n'
import type { Agent, Task, TaskMessage } from '@shared/schema'
import { withTaskModel } from '@shared/tasks/run'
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
  return { usable, defCli, cli, def, defModel, defEffort, fromRole, run: { cli, model, effort } }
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
    return { name: a.name, cli: r.cli, icon: a.icon, model: modelOf(r), effort: effortOf(r) || undefined }
  }
}

/**
 * 对话时选 CLI、模型和思考强度；默认的那项标「（默认）」，用角色时角色的那项标「（角色）」，强度只显示 CLI 的英文取值。
 * 传了 role（用角色的对话）：空值 = 跟随角色；改过的按钮前有个强调色小点，下拉第一行「跟随角色」一点回去
 * （用户 2026-12-11：角色只在开始时选，Agent、模型、强度随时能换）。新建对话、对话页、Chat 页共用这一份。
 * className 换掉外面那层的排法：新建对话的输入框传 contents，三个选择器直接排进工具条那一行，
 * 手机宽度下放不下就整个换到下一行，不被挤成「Claude C…」「med…」（分析稿 U9）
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
  const { usable, defCli, cli, def, defModel, defEffort, fromRole, run } = useChatRun(value, role)
  const modelName = useModelName()
  if (!usable.length) return <span className="px-2 text-footnote text-subtle">{t('没有可用的 Agent')}</span>
  // 默认项的后缀：角色给的写「（角色）」，按钮上会去掉
  const mark = (name: string, isRole: boolean) =>
    isRole ? t('{name}（角色）', { name }) : t('{name}（默认）', { name })
  // 用角色时角色的 CLI 那一项存空值（跟随角色）；不用角色时照旧存 CLI id，对话定下 CLI 后不再跟着默认 CLI 变
  const clisOpts = usable.map((c) => ({
    value: role && c.id === defCli ? '' : c.id,
    label: c.id === defCli ? mark(c.name, !!role) : c.name,
  }))
  const pinCli = role ? value.cli : cli
  const models = def
    ? modelOptions(def, { defaultValue: defModel, extra: [run.model], name: (m) => modelName(m, def.id) }).map((o) =>
        o.value === '' && fromRole ? { ...o, label: mark(modelName(defModel, def.id), true) } : o,
      )
    : []
  // 只列这个模型支持的强度；一个都不支持（模型不能思考）时不显示这一项
  const efforts = def ? defaultEffortOptions(def, defEffort, modelEfforts(def, run.model)) : []
  const modelValue = run.model === defModel ? '' : run.model
  const effortVal = def ? effortValue(def, defEffort, modelEfforts(def, run.model), run.effort) : ''
  // 「跟随角色」那一行：只在用角色、而且这一项改过时出现
  const reset = (changed: boolean, shown: string) =>
    role && changed ? { label: t('跟随角色「{name}」', { name: role.name }), hint: shown } : undefined
  return (
    <div className={className ?? 'flex min-w-0 items-center'}>
      <ChipSelect
        title={role ? t('对话用的 Agent（默认跟随角色，随时能换）') : t('对话用的 Agent')}
        aria={t('对话用的 Agent')}
        value={role && cli === defCli ? '' : cli}
        options={clisOpts}
        // 换了 CLI，模型和思考强度回到那个 CLI 的默认（是角色的 CLI 就回到角色的）
        onChange={(c) => onChange({ cli: c, model: '', effort: '' })}
        dot={(v) => cliColor(v || defCli)}
        changed={!!role && cli !== defCli}
        reset={reset(cli !== defCli, getCli(defCli)?.name ?? defCli)}
        className="max-w-[180px]"
      />
      {models.length > 0 && (
        <ChipSelect
          title={t('模型')}
          value={modelValue}
          options={models}
          // 换了模型，思考强度回到这个模型的默认
          onChange={(m) => onChange({ ...value, cli: pinCli, model: m, effort: '' })}
          changed={!!role && modelValue !== ''}
          reset={reset(fromRole && modelValue !== '', modelName(defModel, def?.id))}
          face={shortModel}
          className="max-w-[200px]"
        />
      )}
      {efforts.length > 1 && (
        <ChipSelect
          title={t('思考强度')}
          value={effortVal}
          options={efforts}
          onChange={(e) => onChange({ ...value, cli: pinCli, effort: e })}
          icon={(e) => <EffortIcon off={isOffEffort(def, e)} />}
          changed={!!role && effortVal !== ''}
          reset={reset(fromRole && effortVal !== '', defEffort)}
          className="max-w-[180px]"
        />
      )}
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

/** 思考强度前的大脑图标：关掉思考时变灰，开着的各档都用强调色（具体档位看旁边的字） */
function EffortIcon({ off }: { off: boolean }) {
  return (
    <Brain aria-hidden className={cn('h-3.5 w-3.5 shrink-0', off ? 'text-subtle' : 'text-accent')} strokeWidth={2.2} />
  )
}

/** 按钮上的模型名只留最后一个「/」后面那段（deepseek/deepseek-v4-flash → deepseek-v4-flash），完整的在悬停和列表里 */
const shortModel = (name: string) => name.slice(name.lastIndexOf('/') + 1) || name

/** 强度在按钮上的写法：用英文档位 id（low / medium / high…），比中文档位名短，各 CLI 的叫法也一致 */
const effortShort = (id: string) => id
