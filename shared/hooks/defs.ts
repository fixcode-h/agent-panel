import { z } from 'zod'
import { t } from '../i18n.ts'
import { DEFAULT_TIER, HOOK_TIERS } from './builtins.ts'
import { SkillOverride } from '../skills/schema.ts'
import { unwrapShell } from '../shell-command.ts'
import { ModelSupportData } from '../models/support.ts'
import { globMatch as matchGlob } from '../text-match/index.ts'
import { DEFAULT_GATEWAY_MODE, GatewaySettings } from '../tool-gateway/types.ts'

/**
 * 钩子的规范（ADR 0049 第二期，设计稿 docs/openspec/changes/agent-hooks 第 6 节）：设置页「钩子」里用户建的、
 * AI 创建的钩子都按这里校验；内置钩子的开关也存在同一份数据里。和 CLI 无关：面板给钩子的输入、钩子回的输出
 * 都是面板自己的统一格式，一个钩子对所有支持这个事件的 CLI 都能用。
 *
 * 硬规则：输入里没有模型回复的文字，钩子也就没法按文字判断状态（AGENTS.md）。
 */

/**
 * 面板事件。前四个是 CLI 的钩子，能影响这一轮：turn.beforeEnd 模型准备结束这一轮；tool.before / tool.after 工具执行前后；
 * context.restored 压缩上下文、续接之后。后面几个（第三期）由面板自己发，只通知、不能改变什么：
 * task.done 对话完成一轮、task.failed 对话失败、task.waitingUser 等你回复或确认、task.wrapRequested 子对话请求收尾、
 * plan.stepDone 计划的某一步做完、schedule.finished 计划任务跑到终态（原来的「计划 Webhook」）
 */
export const HookEventName = z.enum([
  'turn.beforeEnd',
  'tool.before',
  'tool.after',
  'context.restored',
  'task.done',
  'task.failed',
  'task.waitingUser',
  'task.wrapRequested',
  'plan.stepDone',
  'schedule.finished',
])
export type HookEventName = z.infer<typeof HookEventName>

/** 只通知的面板事件：由面板自己发，钩子的输出不看，CLI 也不用支持 */
export const NOTIFY_EVENTS: readonly HookEventName[] = [
  'task.done',
  'task.failed',
  'task.waitingUser',
  'task.wrapRequested',
  'plan.stepDone',
  'schedule.finished',
]
export const isNotifyEvent = (e: HookEventName) => NOTIFY_EVENTS.includes(e)

/** 工具的类别：各家工具名在 CLI 定义的 hooks.toolNames 里对照到这几类，用户钩子按类别匹配才能跨 CLI 通用 */
/** panel 是面板自己的工具（submit_merge、spawn_agents 这些），匹配时「命令开头」填工具名 */
export const ToolKind = z.enum(['shell', 'edit', 'read', 'panel', 'any'])
export type ToolKind = z.infer<typeof ToolKind>

const SCRIPT_MAX = 20000

export const HookDef = z.object({
  /** 面板生成；新建时为空 */
  id: z.string().max(40).default(''),
  name: z.string().trim().min(1, t('名称不能为空')).max(60),
  description: z.string().trim().max(300).default(''),
  event: HookEventName,
  /** 只在这些项目 / 角色 / CLI 里触发；都空表示全部 */
  scope: z
    .object({
      projects: z.array(z.string()).max(50).default([]),
      agents: z.array(z.string()).max(50).default([]),
      clis: z.array(z.string()).max(10).default([]),
    })
    .default({ projects: [], agents: [], clis: [] }),
  /** 只对 tool.* 有意义：工具类别、路径通配（相对项目根）、命令前缀（shell） */
  match: z
    .object({
      tool: ToolKind.default('any'),
      path: z.string().trim().max(200).default(''),
      command: z.string().trim().max(200).default(''),
    })
    .default({ tool: 'any', path: '', command: '' }),
  action: z.discriminatedUnion('type', [
    /** 运行一段 Node 脚本：stdin 进统一格式的 JSON，stdout 出统一格式的 JSON 或空 */
    z.object({ type: z.literal('command'), script: z.string().min(1, t('脚本不能为空')).max(SCRIPT_MAX) }),
    /** POST 同样的 JSON 到一个地址；请求头的值只能引用环境变量，不能直接写密钥 */
    z.object({
      type: z.literal('http'),
      url: z.string().trim().url(t('地址不对')),
      headers: z
        .array(z.object({ key: z.string().trim().min(1).max(60), env: z.string().trim().min(1).max(60) }))
        .max(10)
        .default([]),
    }),
  ]),
  timeoutSec: z.number().int().min(1).max(60).default(5),
  /** 钩子出错、超时、返回格式不对时：放行（默认），或者拒绝（只对 tool.before 有意义） */
  onError: z.enum(['allow', 'deny']).default('allow'),
  /** 新建的、AI 生成的都默认关着，用户看过再打开 */
  enabled: z.boolean().default(false),
  createdBy: z.enum(['user', 'ai']).default('user'),
  updatedAt: z.string().default(''),
})
export type HookDef = z.infer<typeof HookDef>
export type HookDefInput = z.input<typeof HookDef>

/** 数据目录里 hooks.json 的形状：内置钩子的开关（只记改过默认值的）和用户的钩子 */
export const HooksData = z.object({
  builtins: z.record(z.string(), z.boolean()).default({}),
  /** 全局档位：没逐个改过的内置钩子按它开关（旧数据没有这个字段，按标准，行为和以前一样） */
  tier: z.enum(HOOK_TIERS).default(DEFAULT_TIER),
  /** 按项目选的档位（项目 id → 档位）：选了就不再跟全局，项目里逐个改的仍然优先 */
  projectTiers: z.record(z.string(), z.enum(HOOK_TIERS)).default({}),
  /** 按项目单独设的内置钩子开关（项目 id → 钩子 id → 开 / 关），覆盖全局；没设的跟着全局 */
  projects: z.record(z.string(), z.record(z.string(), z.boolean())).default({}),
  /**
   * 按 CLI 关掉的事件（CLI id → 事件）：比如某个中转站上 Codex 的「工具后补说明」会让下一次请求报错，
   * 只在这个 CLI 上关掉它；对所有钩子（内置和自己的）都生效
   */
  cliOff: z.record(z.string(), z.array(HookEventName)).default({}),
  /** 内置钩子的参数（钩子 id → 参数名 → 值），没改过的不记 */
  params: z
    .record(z.string(), z.record(z.string(), z.union([z.array(z.string().max(300)).max(50), z.number()])))
    .default({}),
  hooks: z.array(HookDef).default([]),
  /** 按模型档位加强扶持（shared/models/support.ts）：总开关和按档位改过的值；旧数据没有，按默认（开） */
  modelSupport: ModelSupportData.default({ enabled: true, values: {} }),
  /** 技能推送（ADR 0083）：用户在「Agent 工具 → 技能」里对每个技能的改动（开关、每个对话都带、条件），没改过的不记 */
  skills: z.record(z.string(), SkillOverride).default({}),
  /** 工具网关（ADR 0084）：模式存在这里，和内置钩子的开关一起导出、备份；旧数据没有，按默认（观察） */
  gateway: GatewaySettings.default({ mode: DEFAULT_GATEWAY_MODE, mcpProxy: true, projects: {} }),
  /** 做过的一次性迁移：webhook 是设置里原来的「计划 Webhook」迁成钩子 */
  migrated: z.object({ webhook: z.boolean().default(false) }).default({ webhook: false }),
})
export type HooksData = z.infer<typeof HooksData>

/** 交给用户钩子的输入（统一格式，与 CLI 无关；不含模型回复的文字，也不含凭据） */
export interface HookInput {
  event: HookEventName
  task: { id: string; title: string; parent: boolean }
  project: { id: string; path: string }
  agent: { id: string; name: string }
  cli: string
  tool?: {
    kind: ToolKind
    name: string
    input: Record<string, unknown>
    /** 面板工具去掉前缀的名字（不是面板工具为空） */
    panel?: string
    /** 工具后才有：执行结果（截短）和是不是失败了（CLI 报不出失败时没有 failed） */
    result?: { output: string; failed?: boolean }
  }
  plan?: { done: number; total: number; current: string }
  /**
   * 子对话的评审走到哪了（shared/review/status.ts）：none 不用等评审、pending 评审没做完或意见没处理完、
   * settled 评审步骤已完成且评审交了结论。只有子对话有；插件按它决定「改完之后」的事挪到评审修完再做（例如 UE 插件问要不要跑 GameTest）
   */
  review?: 'none' | 'pending' | 'settled'
  /** 只通知的对话事件（task.* / plan.stepDone）：对话现在的状态，做完的那一步（plan.stepDone）或收尾说明（task.wrapRequested） */
  notice?: { status: string; step: string }
  /**
   * schedule.finished：计划这一轮的结果。result 是 run 成功启动 / fail 启动失败 / miss 错过 / blocked 上游没成功，
   * 字段和原来的计划 Webhook 载荷一样（见 server/webhook.ts）
   */
  schedule?: Record<string, string>
}

/** 钩子的输出：block 只对 turn.beforeEnd，deny 只对 tool.before，context 对其余三种 */
export interface HookOutput {
  block?: boolean
  deny?: boolean
  reason?: string
  context?: string
}

/** 按事件检查输出：多出事件不支持的字段算格式错，返回错误说明；空对象（不表态）合法 */
export function checkOutput(event: HookEventName, raw: unknown): { out: HookOutput } | { error: string } {
  // 只通知的事件不看输出：HTTP 钩子收到的多半是对方服务的回执，不当成格式错
  if (raw === undefined || raw === null || raw === '' || isNotifyEvent(event)) return { out: {} }
  if (typeof raw !== 'object' || Array.isArray(raw)) return { error: t('输出要是一个 JSON 对象') }
  const o = raw as Record<string, unknown>
  const allowed: Partial<Record<HookEventName, string[]>> = {
    'turn.beforeEnd': ['block', 'reason'],
    'tool.before': ['deny', 'reason', 'context'],
    'tool.after': ['context'],
    'context.restored': ['context'],
  }
  const extra = Object.keys(o).filter((k) => !(allowed[event] ?? []).includes(k))
  if (extra.length) return { error: t('{event} 不支持这些字段：{list}', { event, list: extra.join('、') }) }
  for (const k of ['reason', 'context'] as const)
    if (o[k] !== undefined && typeof o[k] !== 'string') return { error: t('{key} 要是字符串', { key: k }) }
  if ((o.block === true || o.deny === true) && !String(o.reason ?? '').trim())
    return { error: t('拦住或拒绝时要写 reason，告诉模型为什么') }
  return {
    out: {
      ...(o.block === true ? { block: true } : {}),
      ...(o.deny === true ? { deny: true } : {}),
      ...(typeof o.reason === 'string' ? { reason: o.reason } : {}),
      ...(typeof o.context === 'string' ? { context: o.context } : {}),
    },
  }
}

/** 简单的路径通配：** 跨目录，* 不跨目录，? 一个字符（写法统一在 shared/text-match） */
export function globMatch(glob: string, file: string): boolean {
  return matchGlob(glob, file)
}

/**
 * 一段两头的引号（拆段时引号里的 && 也被切开，剩下半边引号）：比前缀前去掉。
 * 引号成对时只去掉整段外面包的那一层：`"D:\Program Files\…\Build.bat" 参数` 开头的引号要留着，
 * 去掉了程序名就成了 `D:\Program`，长命令守卫认不出这是编译（用户 2026-11-12 报前台 Build.bat 没被拦）
 */
const unquote = (s: string) => {
  const t = s.trim()
  const even = (q: string) => (t.split(q).length - 1) % 2 === 0
  if (!even('"') || !even("'")) return t.replace(/^["']+|["']+$/g, '').trim()
  const q = t[0]
  if ((q === '"' || q === "'") && t.length > 1 && t.endsWith(q) && !t.slice(1, -1).includes(q))
    return t.slice(1, -1).trim()
  return t
}

/**
 * shell 命令拆成一段一段（按 &&、||、;、|、换行）：模型常写成 `cd 项目 && npm test`，按整条命令的开头比
 * 「npm test」就对不上了。整条和每一段都先剥掉外壳（cmd /c、wsl -e、powershell -Command、bash -c……，见 shared/shell-command.ts），
 * 去掉两头的空白和引号，按段比命令前缀
 */
export function commandSegments(cmd: string): string[] {
  return unwrapShell(cmd)
    .split(/&&|\|\||;|\||\n/)
    .map((x) => unquote(unwrapShell(unquote(x))))
    .filter(Boolean)
}

/** 用户钩子在这次触发里管不管：范围、工具类别、路径、命令前缀都对上才跑 */
export function hookApplies(h: HookDef, input: HookInput, rel = ''): boolean {
  if (!h.enabled || h.event !== input.event) return false
  const s = h.scope
  if (s.projects.length && !s.projects.includes(input.project.id)) return false
  if (s.agents.length && !s.agents.includes(input.agent.id)) return false
  if (s.clis.length && !s.clis.includes(input.cli)) return false
  if (!input.event.startsWith('tool.')) return true
  const tool = input.tool
  if (!tool) return false
  if (h.match.tool !== 'any' && h.match.tool !== tool.kind) return false
  if (h.match.path && !(rel && globMatch(h.match.path, rel))) return false
  // 面板工具按工具名比（「命令开头」填 submit_merge 这类名字），shell 按命令逐段比
  if (h.match.command && tool.kind === 'panel') return (tool.panel ?? '') === h.match.command
  if (h.match.command && !commandSegments(String(tool.input.command ?? '')).some((c) => c.startsWith(h.match.command)))
    return false
  return true
}
