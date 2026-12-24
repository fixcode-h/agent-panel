import { agentRun, defaultSettings, runCliSettings } from '@shared/settings'
import { getCli } from '@shared/clis'
import { t } from '@shared/i18n'
import { bareModel, isProviderRef, keyProvider, parseModelRef } from '@shared/providers/ref'
import { convRun } from '@shared/providers/redirect'
import { providerName } from '@shared/providers/problem'
import { canRun, modelProtocols } from '@shared/providers/route'
import { tiersOn } from '@shared/providers/tiers'
import type { Agent, CliStatus, Settings, Task, TaskMessage } from '@shared/schema'
import { runLabelIn, useModelName, useRunLabel } from '@/lib/model-name'
import { useData } from '@/lib/data'
import { problemShort } from '@/lib/models/issue'
import { runMode, useCliDef } from '@/lib/cli-models'
import { cliColor, modelEfforts } from '@/lib/cli-style'
import {
  effortDefault,
  fallbackCli,
  fastState,
  pickCli,
  pickModel,
  runOfPick,
  shownRef,
  unpinned,
  type ChatRun,
  type RunRole,
} from '@/lib/models/chat-run'
import { useModelOptions } from '@/lib/models/choices'
import { toast } from '@/lib/toast'
import { useAgentView } from '@/lib/agent-view'
import { ModelListFooter, RunNote } from '@/components/ui/model-picker'
import { RunPicker, type RunPickerPart } from '@/components/ui/run-picker'
import { SelectSearchList } from '@/components/ui/select-search'
import type { Author } from './Messages'

export type { ChatRun, RunRole }

/**
 * 对话下一轮实际用谁跑、什么模型和强度，和服务端同一个算法（lib/models/chat-run.ts 的 runOfPick → convRun）：
 * 空值换成实际会用的默认，下拉里总是显示真实的值。
 * run 是解析好的结果；save 是该存进对话的写法：没点名 Agent 的留空，由角色、全局三档或选的供应商决定用谁跑。
 * fromRole：现在的值是角色给的
 */
export function useChatRun(pick: ChatRun, role?: RunRole) {
  const { settings, clis } = useData()
  const s = settings ?? defaultSettings()
  // 只列能用的：装好了而且没在设置里停用
  const usable = clis.filter((c) => c.installed && c.enabled)
  const spare = fallbackCli(usable)
  // 不用角色、没选供应商时，默认 Agent 没装、停用了就先用一个能用的，不让新用户卡在第一句
  const usablePick = (v: ChatRun): ChatRun => {
    if (role || !spare) return v
    const r = runOfPick(v, role, s)
    if (r.problem || r.route.api !== undefined || usable.some((c) => c.id === r.cli)) return v
    return { ...v, cli: spare, model: '', effort: '' }
  }
  const now = usablePick(pick)
  const agent = runOfPick(now, role, s)
  const base = runOfPick(
    usablePick({ cli: '', model: '', effort: '', at: pick.at && { ...pick.at, swaps: undefined } }),
    role,
    s,
  )
  const { cli } = agent
  const def = useCliDef(cli || undefined, runMode(agent))
  const own = def?.models.find((m) => m.isDefault)?.id || def?.models[0]?.id || ''
  const model = agent.model || own
  const defModel = base.cli === cli && base.api === agent.api ? base.model || own : base.model
  const efforts = def ? modelEfforts(def, model) : []
  // 没指定强度时服务端用的那个；换成别的模型后旧强度可能不适用（CLI 会直接报错退出），也回到它
  const defEffort = def ? effortDefault(def, model, runOfPick({ ...now, effort: '' }, role, s).effort) : ''
  const effort = efforts.some((e) => e.id === agent.effort) ? agent.effort : defEffort
  const fast = fastState(def, model, runCliSettings(s, agent).options.fast)
  const pinned = now.cli || unpinned(now.model, cli, !!role, s)
  // 不用角色、也没设三档的，照旧把现在的模型和强度一起记下：以后改了默认 Agent 的设置，开着的对话不跟着变
  const fixed = !role && !!pinned && !isProviderRef(now.model)
  return {
    usable,
    defCli: base.cli,
    cli,
    def,
    defModel,
    defEffort,
    fromRole: !!role && !pick.cli && !pick.model,
    fast,
    run: { cli, model, effort },
    save: {
      cli: pinned,
      model: now.model || (fixed ? model : ''),
      effort: pick.effort || (fixed ? effort : ''),
    },
    /** 选的和默认的各自算出来的那次运行（供应商、出了什么问题、临时换自谁） */
    agent,
    base,
  }
}

/**
 * 对话里一条回复的署名：Agent 名字，哪家的哪个模型和思考强度（没记模型时是 Agent 自己的默认模型）。
 * 传了 role（用角色的对话）：名字和图标用角色的，CLI、模型、强度仍按这一轮实际跑的写，
 * 对话里换过 Agent / 模型时回复头跟着显示换过的（用户 2026-12-18：角色配的是 Claude，实际在跑 Codex，回复头却写角色的模型）
 */
export function useRunAuthor(
  run: (Omit<ChatRun, 'at'> & { api?: string }) | undefined,
  role?: { name: string; icon?: string },
): Author | undefined {
  const def = useCliDef(run?.cli || undefined)
  const shown = useAuthorModel()
  if (!run || !def) return undefined
  // 老记录没记模型的写它自己的默认；走供应商的没有「自己的默认」可猜
  const model = shown({ ...run, model: run.model || (run.api ? '' : def.models.find((m) => m.isDefault)?.id || '') })
  return {
    name: role?.name ?? def.name,
    cli: def.id,
    icon: role?.icon ?? 'sparkles',
    model: model || undefined,
    // 强度只显示 CLI 的英文取值
    effort: run.effort || undefined,
  }
}

/** 署名里的模型：走供应商的带上是哪家（同名模型几家都有），用账号的只写模型名；配了映射的显示映射到的 */
function useAuthorModel() {
  const modelName = useModelName()
  const label = useRunLabel()
  return (run: { cli: string; model: string; api?: string }) =>
    !run.model ? '' : run.api ? label(run) : modelName(run.model, run.cli, run.api)
}

/** 回复署名要用到的对话字段：对话自己换过的 CLI / 模型 / 强度，临时改道（和服务端 convRun 同一套） */
type RunTask = Pick<Task, 'mode' | 'agentId'> &
  Partial<Pick<Task, 'cli' | 'model' | 'effort' | 'sessionCli' | 'quotaResume'>>

/**
 * 角色说的回复的署名（回复头、吸顶头、还没输出时的占位共用这一个）：
 * 这条回复记了实际用的 CLI / 模型 / 强度（对话里的回复都记，runner.ts 的 run）就照记的写；
 * 没记的（工作流节点、旧消息）按对话现在的选择算（convRun），再没有才是角色自己的配置
 */
export function useAgentAuthor(task?: RunTask) {
  const { settings } = useData()
  const { modelOf } = useAgentView()
  const shown = useAuthorModel()
  const s = settings ?? defaultSettings()
  return (a: Agent, m?: Pick<TaskMessage, 'run'>): Author => {
    const now = m?.run ? undefined : task ? convRun(a, task, s) : agentRun(a, s)
    const r = m?.run ?? { ...now!, api: now!.route.api }
    return {
      name: a.name,
      cli: r.cli,
      icon: a.icon,
      model: r.api ? shown(r) : modelOf({ cli: r.cli, model: r.model }),
      effort: r.effort || undefined,
      fast: m?.run?.fast,
    }
  }
}

/** 按钮和卡片上「哪家 / 哪个模型」的两段 */
function useRunParts() {
  const { settings } = useData()
  const s = settings ?? defaultSettings()
  return (run: { cli: string; model: string; api?: string }) => {
    const text = runLabelIn(s, run)
    const who = run.api ? providerName(run.api, s) : (getCli(run.cli)?.name ?? run.cli)
    const model = run.api ? text.slice(who.length).replace(/^ · /, '') : run.model
    return { who, model: shortModel(model) }
  }
}

/** 「用 X 跑」那一行点开的列表：自动排最前；跑不了现在选的那家的也列，换过去模型回到它自己的默认 */
function cliOptions(o: { usable: CliStatus[]; pick: ChatRun; auto: string; settings: Settings }) {
  const ref = parseModelRef(o.pick.model)
  const api = ref.kind === 'provider' ? o.settings.apis.find((a) => a.id === ref.provider) : undefined
  const protocols = api && ref.kind === 'provider' ? modelProtocols(api, ref.model) : undefined
  return [
    { value: '', label: t('自动（{cli}）', { cli: getCli(o.auto)?.name ?? o.auto }), dot: cliColor(o.auto) },
    ...o.usable.map((c) => ({
      value: c.id,
      label: c.name,
      dot: cliColor(c.id),
      hint: protocols
        ? canRun(c.id, protocols)
          ? ''
          : t('用不了这家，换成它的默认模型')
        : (o.settings.clis[c.id]?.authMode ?? 'account') === 'api'
          ? t('API')
          : t('账号登录'),
    })),
  ]
}

/**
 * 对话时选模型、思考强度和快速模式，合成一个按钮（照 Codex 的选择器，用户 2026-12-18 选的 E3，组件见 ui/run-picker.tsx）。
 * 选的是「哪家的哪个模型」（全部供应商 + 登录着的账号 + 三档），用哪个 Agent 跑由面板配，收在卡片最下面一行小字里能换。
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
  const { settings, patchSettings } = useData()
  const s = settings ?? defaultSettings()
  const { usable, cli, def, defEffort, fast, run, save, agent, base } = useChatRun(value, role)
  const parts = useRunParts()
  const label = useRunLabel()
  if (!usable.length) return <span className="px-2 text-footnote text-subtle">{t('没有可用的 Agent')}</span>
  const on = tiersOn(s.tiers)
  const shown = parts({ cli, model: run.model, api: agent.api })
  const baseText = label({ cli: base.cli, model: base.model, api: base.api })
  const ref = shownRef(value, agent, run.model, s)
  // 点名了 Agent：用角色、启用了三档时空着才是自动；老的「不用角色」对话存着当时的默认 Agent，不算点名
  const pinned = !!value.cli && (!!role || on || isProviderRef(value.model) || value.cli !== base.cli)
  const effortSet = run.effort !== defEffort
  const dirty = pinned || (!!ref && ref !== shownRef(NO_REF, base, base.model, s)) || effortSet
  const steps = def
    ? modelEfforts(def, run.model).map((e) => ({
        id: e.id,
        label: def.efforts.find((x) => x.id === e.id)?.label ?? e.id,
      }))
    : []
  // 存的时候只要这三项；at 是算的时候用的
  const send = (v: ChatRun) => onChange({ cli: v.cli, model: v.model, effort: v.effort })
  // 闪电改的是这个 CLI 设置里的「快速模式」（和 Codex、Claude Code 自己的 /fast 一样跟着 CLI 走，设置 → Agent 里是同一个开关），
  // 用这个 CLI 的对话都跟着变，下一轮回复开始生效
  const toggleFast = async () => {
    try {
      await patchSettings({ clis: { [cli]: { options: { fast: !fast.on } } } })
    } catch (e) {
      toast.error((e as Error).message)
    }
  }
  const from = agent.swapped && swappedText(agent.swapped, s, label)
  const cliName = getCli(cli)?.name ?? cli
  const modelPart: RunPickerPart = {
    key: 'model',
    lead: agent.problem ? { label: problemShort(agent.problem), bad: true } : { label: shown.who, dot: cliColor(cli) },
    label: shown.model || t('默认模型'),
    title: t('模型'),
    changed: !!role && (!!value.model || pinned),
    list: (done) => (
      <ChatModelList
        value={ref}
        empty={role ? t('{name}（角色）', { name: baseText }) : t('{name}（默认）', { name: baseText })}
        // 走账号的那个 Agent 总是列出来：登录状态认不出来（用环境变量登录的）时，别让正在用的那家整个不见
        keep={agent.api ? '' : cli}
        onPick={(v) => {
          send(pickModel(v, { cli: base.cli, hasRole: !!role }, s))
          done()
        }}
      />
    ),
  }
  return (
    <div className={className ?? 'flex min-w-0 items-center'}>
      <RunPicker
        aria={t('对话用的模型')}
        title={[
          role ? t('对话用的模型和思考强度（默认跟随角色，随时能换）') : t('对话用的模型和思考强度'),
          `${label({ cli, model: run.model, api: agent.api, problem: agent.problem })}${run.effort ? ` · ${run.effort}` : ''}${fast.on ? ` · ${t('快速')}` : ''}`,
          t('用 {cli} 跑', { cli: cliName }),
          from,
        ]
          .filter(Boolean)
          .join('\n')}
        parts={[modelPart]}
        foot={{
          key: 'cli',
          label: pinned ? t('用 {cli} 跑', { cli: cliName }) : t('用 {cli} 跑（自动）', { cli: cliName }),
          title: t('用哪个 Agent 跑'),
          dot: cliColor(cli),
          changed: !!role && pinned,
          value: pinned ? value.cli : '',
          options: cliOptions({
            usable,
            pick: value,
            auto: runOfPick({ ...value, cli: '' }, role, s).cli,
            settings: s,
          }),
          onChange: (c) => {
            const next = pickCli(c, value, s)
            send({ ...next, cli: c || unpinned(next.model, base.cli, !!role, s) })
          },
          note: t('一般不用管：选了模型，面板会配好能跑它的 Agent。换了 Agent，它跑不了的模型会回到它自己的默认。'),
        }}
        steps={steps}
        step={run.effort}
        onStep={(e) => send({ ...value, cli: save.cli, effort: e === defEffort ? '' : e })}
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
                label: role
                  ? t('跟随角色「{name}」', { name: role.name })
                  : t('回到默认的 {model}', { model: baseText }),
                onReset: () => send(pickModel('', { cli: base.cli, hasRole: !!role }, s)),
              }
            : undefined
        }
        extra={
          <>
            {from && <p className="text-caption text-warning">{from}</p>}
            <RunNote run={agent} permission={role?.permission} />
          </>
        }
      />
    </div>
  )
}

const NO_REF: ChatRun = { cli: '', model: '', effort: '' }

/** 卡片里的模型列表：三档、各家供应商、登录着的账号，能搜；点开了才去读账号的模型 */
function ChatModelList({
  value,
  empty,
  keep,
  onPick,
}: {
  value: string
  empty: string
  keep: string
  onPick: (ref: string) => void
}) {
  const { options, loading } = useModelOptions({ value, tiers: true, allowEmpty: empty, keep })
  return (
    <div className="flex max-h-[min(26rem,60vh)] flex-col">
      <SelectSearchList
        options={options}
        value={value}
        onPick={onPick}
        label={t('模型')}
        footer={<ModelListFooter loading={loading} add onLeave={() => {}} />}
      />
    </div>
  )
}

/** 供应商出过问题、临时换过来的：写清原来是谁 */
function swappedText(key: string, s: Settings, label: ReturnType<typeof useRunLabel>) {
  const name = bareModel(key) === '*' ? providerName(keyProvider(key), s) : label({ cli: '', model: key })
  return t('原来是 {name}，出过问题，临时换到这个', { name })
}

/** 角色实际用的思考强度（英文档位 id）：回复头「· 模型 · 强度」用，和执行时同一个取值（agentRun） */
export function useEffortOf() {
  const { settings } = useData()
  const s = settings ?? defaultSettings()
  // 和输入框上的模型按钮一致：强度写英文档位 id，比中文档位名短，各 CLI 的叫法也一致
  return (a: { cli: string; model: string; effort?: string }) => agentRun(a, s).effort
}

/** 按钮上的模型名只留最后一个「/」后面那段（deepseek/deepseek-v4-flash → deepseek-v4-flash），完整的在悬停和列表里 */
const shortModel = (name: string) => name.slice(name.lastIndexOf('/') + 1) || name
