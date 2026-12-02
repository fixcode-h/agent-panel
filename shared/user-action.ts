import type { TaskBug } from './bug/task-bug.ts'
import { z } from 'zod'
import { BugCollect } from './bug/diagnosis-schema.ts'
import { t } from './i18n.ts'

/**
 * 等你操作（request_user_action）：Agent 要用户离开对话去做一件事（跑一次 PIE、复现、在设备上看效果、
 * 给一个只在用户手里的文件），做完交回结果再接着做。提问只用来让用户拿主意，这类事不走提问
 * （用户 2026-11-05 定的，见 docs/openspec/changes/user-action-wait/design.md）。
 *
 * 不阻塞进程：发起后这一轮正常结束，对话状态归到「等你处理」；用户在输入框发送（交回）、点「完成了」「做不了」「跳过」
 * 时由面板把结果推回去，开新一轮接着做。判定只看用户按了什么，不看贴的内容像不像日志。
 * 只放结构和纯函数（schema.ts 经 task-request.ts 引用它），不引 task.ts，免得循环
 */

/** 要交回什么：步骤和日志写法复用 Bug 复现的那一套（BugCollect），kind 区分只要确认还是要交回东西 */
export const UserActionCollect = BugCollect.extend({
  kind: z.enum(['confirm', 'result']).catch('result').default('result'),
})
export type UserActionCollect = z.infer<typeof UserActionCollect>

export const UserActionStatus = z.enum(['waiting', 'done', 'returned', 'cannot', 'skipped', 'cancelled'])
export type UserActionStatus = z.infer<typeof UserActionStatus>

export const UserAction = z.object({
  id: z.string(),
  title: z.string().max(200),
  why: z.string().max(1000).default(''),
  collect: UserActionCollect,
  /** 最多一个「也可以这样」：拿同一份东西的另一种办法 */
  alternative: z
    .object({ title: z.string().max(200), steps: z.array(z.string().max(500)).max(8).default([]) })
    .optional()
    .catch(undefined),
  /** 用户点「跳过」时它怎么继续：必填，用户才敢跳过 */
  fallback: z.string().max(1000).default(''),
  /**
   * 到了的判断条件（ADR 0093）：Agent 原样写的 {by, label, all: [条件…], …}，by 对得上的插件来判断（ServerPlugin.arrival）。
   * 只给准备环境（collect.kind: confirm）用
   */
  until: z.record(z.string(), z.unknown()).optional().catch(undefined),
  /** 插件报的此刻状态：卡片上逐条打勾；arrived 时面板替用户点「完成了」 */
  arrival: z
    .object({
      items: z
        .array(z.object({ label: z.string().max(200), ok: z.boolean(), actual: z.string().max(300).optional() }))
        .max(12)
        .default([]),
      arrived: z.boolean().default(false),
      error: z.string().max(500).default(''),
      at: z.string().default(''),
    })
    .optional()
    .catch(undefined),
  /** 用户在卡片上点了「录一段给它」：插件回的说明 */
  recording: z.string().max(500).optional().catch(undefined),
  status: UserActionStatus.default('waiting'),
  /** 交回的文字（输入框里发的原文，截断）和附带的文件路径；做不了时 text 是原因 */
  reply: z
    .object({ text: z.string().max(4000).default(''), files: z.array(z.string()).default([]) })
    .optional()
    .catch(undefined),
  /** 撤掉的原因（对话被停止、发起了新的） */
  reason: z.string().max(300).default(''),
  at: z.string(),
  endedAt: z.string().optional(),
})
export type UserAction = z.infer<typeof UserAction>

/** 一个对话最多留这么多条记录（最近的在最后） */
export const USER_ACTION_KEEP = 20
/** 步骤数上限：再多就该拆成几件事，或者 Agent 自己先做掉一部分 */
const MAX_STEPS = 8

type WithActions = { userActions?: UserAction[] }

/** 这个对话正在等用户做的那一件（一次只挂一件） */
export const pendingAction = (tk: WithActions) =>
  [...(tk.userActions ?? [])].reverse().find((a) => a.status === 'waiting')

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const strs = (v: unknown, max: number) =>
  (Array.isArray(v) ? v : [])
    .map((x) => str(x, max))
    .filter(Boolean)
    .slice(0, MAX_STEPS)

/**
 * request_user_action 的参数整理和校验：返回给 Agent 的话不翻译。
 * bug：用户报的 Bug 对话只许准备环境（collect.kind: confirm），复现贴日志、交验证结果都在诊断报告弹窗里
 */
export function requestAction(
  tk: WithActions & { bug?: Pick<TaskBug, 'kind'> },
  input: Record<string, unknown> | undefined,
  id: string,
  now = new Date().toISOString(),
): { ok: boolean; info: string; action?: UserAction } {
  const a = input ?? {}
  // 用户报的 Bug（ADR 0092）：只放开「准备环境」（进到玩法点、开 PIE、打开某个界面），到了 Agent 自己验；
  // 复现贴日志、交验证结果照旧在诊断报告弹窗里交，不另开一套
  const ck = (a.collect ?? {}) as Record<string, unknown>
  if (tk.bug?.kind === 'report' && ck.kind !== 'confirm')
    return {
      ok: false,
      info: '这是用户报的 Bug：要用户复现贴日志、交验证结果，按流程用 submit_diagnosis / request_logs，在诊断报告弹窗里交。request_user_action 在 Bug 对话里只用来请用户把环境准备好（进到玩法点、开 PIE、打开某个界面），collect.kind 写 confirm，到了你自己验。',
    }
  if (pendingAction(tk))
    return {
      ok: false,
      info: '已经有一件在等用户做了：一次只挂一件。几件有先后的事写成同一个请求的几步；等用户交回后再发下一件。',
    }
  const title = str(a.title, 200)
  const c = (a.collect ?? {}) as Record<string, unknown>
  const steps = strs(c.steps ?? a.steps, 500)
  const fallback = str(a.fallback, 1000)
  const miss = [!title && 'title', !steps.length && 'collect.steps', !fallback && 'fallback'].filter(Boolean)
  if (miss.length)
    return {
      ok: false,
      info: `${miss.join('、')} 没写：title 一句话写要用户做什么，collect.steps 写 1~${MAX_STEPS} 步具体动作，fallback 写用户跳过时你怎么继续。`,
    }
  const until = untilOf(a.until)
  if (typeof until === 'string') return { ok: false, info: until }
  if (until && c.kind !== 'confirm')
    return { ok: false, info: 'until 只给准备环境用：collect.kind 写 confirm（到了你自己验，不用用户交回东西）。' }
  const alt = (a.alternative ?? undefined) as Record<string, unknown> | undefined
  const altTitle = str(alt?.title, 200)
  const action = UserAction.parse({
    id,
    title,
    why: str(a.why, 1000),
    collect: {
      steps,
      where: str(c.where, 500),
      filter: str(c.filter, 300),
      expect: str(c.expect, 2000),
      kind: c.kind === 'confirm' ? 'confirm' : 'result',
    },
    alternative: altTitle ? { title: altTitle, steps: strs(alt?.steps, 500) } : undefined,
    fallback,
    until,
    at: now,
  })
  tk.userActions = [...(tk.userActions ?? []), action].slice(-USER_ACTION_KEEP)
  return {
    ok: true,
    info: `已登记，等用户操作。${until ? '带了 until：面板请插件盯着条件，全部成立时自动替用户点「完成了」并把那一刻的现场交给你（判断不了时用户手动点）。' : ''}不依赖结果的事可以先做完；做完就结束这一轮，不用调用 end_turn。用户交回、做完、做不了或跳过时，面板会作为新消息推给你。`,
    action,
  }
}

/** until 的上限：条件太多就该拆成几步 */
const MAX_UNTIL = 12

/** 整理 Agent 写的 until：返回 undefined（没写）、整理好的对象，或给 Agent 的错误 */
function untilOf(v: unknown): Record<string, unknown> | undefined | string {
  if (v === undefined || v === null || v === '') return undefined
  if (typeof v !== 'object' || Array.isArray(v)) return 'until 要是对象：{by, label, all: [条件…]}。'
  const u = v as Record<string, unknown>
  const by = typeof u.by === 'string' ? u.by.trim() : ''
  if (!by) return 'until.by 没写：哪个插件判断这些条件（UE 写 ue）。'
  const all = Array.isArray(u.all) ? u.all : []
  if (!all.length && !u.map && u.pie === undefined)
    return 'until 没写条件：all 写 1~12 条判断（写法照 GameTest 统一条件），或写 map / pie。'
  if (all.length > MAX_UNTIL) return `until.all 最多 ${MAX_UNTIL} 条：只写「到了」必须成立的几条。`
  if (JSON.stringify(u).length > 4000) return 'until 太长了（超过 4000 字）：只写「到了」必须成立的几条。'
  return { ...u, by }
}

/** 用户怎么结束等待：returned 是在输入框里发送了交回的内容 */
export type ActionSettle = 'returned' | 'done' | 'cannot' | 'skipped'

/**
 * 用户结束等待：记下结果，返回推给 Agent 的话（不翻译）。不是在等的那一件时报错（已经交过、被撤掉了）
 */
export function settleAction(
  tk: WithActions,
  actionId: string,
  how: ActionSettle,
  reply: { text?: string; files?: string[] } = {},
  now = new Date().toISOString(),
): { ok: true; action: UserAction; prompt: string } | { ok: false; error: string } {
  const a = tk.userActions?.find((x) => x.id === actionId)
  if (!a) return { ok: false, error: t('这件事已经不在了') }
  if (a.status !== 'waiting') return { ok: false, error: t('这件事已经结束了') }
  const text = (reply.text ?? '').trim()
  if (how === 'cannot' && !text) return { ok: false, error: t('写一下做不了的原因') }
  a.status = how
  a.endedAt = now
  if (text || reply.files?.length) a.reply = { text: text.slice(0, 4000), files: (reply.files ?? []).slice(0, 20) }
  return { ok: true, action: a, prompt: actionPrompt(a) }
}

/** 推给 Agent 的话：交回的内容本身是用户消息的原文，这里只写前面那一句 */
export function actionPrompt(
  a: Pick<UserAction, 'title' | 'status' | 'fallback' | 'reply'> & Partial<Pick<UserAction, 'arrival' | 'until'>>,
): string {
  const head = `【面板】`
  switch (a.status) {
    case 'returned':
      return `${head}用户完成了你请求的操作「${a.title}」，下面是交回的内容（附件按路径给出）。按你发起时写的 why 接着做。`
    case 'done':
      return `${head}用户完成了你请求的操作「${a.title}」，没有要交回的内容。${arrivalNote(a)}接着做。`
    case 'cannot':
      return `${head}用户做不了「${a.title}」：${a.reply?.text ?? ''}。换个办法，或者按你写的退路继续：${a.fallback}`
    case 'skipped':
      return `${head}用户跳过了「${a.title}」。按你写的退路继续：${a.fallback}`
    default:
      return ''
  }
}

/** 完成时带上到达条件的情况：面板判断的到了、还是用户手动点的（有几条没成立） */
function arrivalNote(a: Partial<Pick<UserAction, 'arrival' | 'until'>>): string {
  if (!a.until) return ''
  const r = a.arrival
  if (r?.arrived) return '面板判断条件全部成立（见下面的现场）。'
  const miss = (r?.items ?? []).filter((x) => !x.ok).map((x) => `${x.label}${x.actual ? `（${x.actual}）` : ''}`)
  if (r?.error) return `面板没能判断条件（${r.error}），是用户手动点的：先自己确认到了再验。`
  return miss.length ? `是用户手动点的，这几条当时还没成立：${miss.join('、')}；先自己确认到了再验。` : ''
}

/** 对话停止、发起新的一件时撤掉还在等的：返回撤掉的那件 */
export function cancelAction(tk: WithActions, reason: string, now = new Date().toISOString()) {
  const a = pendingAction(tk)
  if (!a) return undefined
  a.status = 'cancelled'
  a.reason = reason.slice(0, 300)
  a.endedAt = now
  return a
}

/** 等了多久（分钟，向下取整） */
export const waitedMinutes = (a: Pick<UserAction, 'at' | 'endedAt'>, now = Date.now()) =>
  Math.max(0, Math.floor(((a.endedAt ? Date.parse(a.endedAt) : now) - Date.parse(a.at)) / 60000))

/** 等待时长的说法：不到 1 分钟单独说，免得写成「0 分钟」 */
export function waitedText(a: Pick<UserAction, 'at' | 'endedAt'>, now = Date.now()): string {
  const m = waitedMinutes(a, now)
  if (m < 1) return t('不到 1 分钟')
  if (m < 60) return t('{n} 分钟', { n: m })
  return t('{h} 小时 {m} 分钟', { h: Math.floor(m / 60), m: m % 60 })
}

/**
 * 提问卡上的「这需要我去操作」：用户觉得这不是要他拿主意，而是要他去做一件事。提问按拒绝结束，
 * 交给 Agent 的就是这句（不翻译）。面板不替用户判断，只给这个出口
 */
export const NOT_A_CHOICE =
  '这不是要用户选的问题，而是要用户去做的事：改用 request_user_action 写清步骤（做什么、交回什么、跳过时你怎么继续），不要再用提问问这件事。'

/** 撤掉的原因：停止对话时写进记录 */
export const CANCEL_STOPPED = () => t('对话被停止了')
