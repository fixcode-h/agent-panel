import type { HookEventName } from '@shared/hooks/defs'
import { t } from '@shared/i18n'

/** 钩子事件在界面上的叫法（设置页「钩子」、AI 创建的预览共用） */
const LABELS: Record<HookEventName, () => string> = {
  'turn.beforeEnd': () => t('结束前'),
  'tool.before': () => t('工具前'),
  'tool.after': () => t('工具后'),
  'context.restored': () => t('压缩后'),
  'task.done': () => t('对话完成'),
  'task.failed': () => t('对话失败'),
  'task.waitingUser': () => t('等你回复'),
  'task.wrapRequested': () => t('请求收尾'),
  'plan.stepDone': () => t('计划完成一步'),
  'schedule.finished': () => t('计划任务跑完'),
}

export function eventLabel(e: HookEventName | string): string {
  return LABELS[e as HookEventName]?.() ?? e
}

/** 每个事件一句话说明：什么时候触发、能做什么 */
const HINTS: Record<HookEventName, () => string> = {
  'turn.beforeEnd': () => t('模型准备结束这一轮时；可以拦住，让它在同一轮里接着做'),
  'tool.before': () => t('工具执行前；可以拒绝这次调用，或补一段说明'),
  'tool.after': () => t('工具返回后；可以补一段说明'),
  'context.restored': () => t('压缩上下文、续接之后；可以补一段说明'),
  'task.done': () => t('对话完成一轮时；只通知，输出不看'),
  'task.failed': () => t('对话执行失败时；只通知，输出不看'),
  'task.waitingUser': () => t('对话停下来等你回复或确认时；只通知，输出不看'),
  'task.wrapRequested': () => t('子对话请父对话收尾时；只通知，输出不看'),
  'plan.stepDone': () => t('计划里的某一步做完时；只通知，输出不看'),
  'schedule.finished': () =>
    t('计划任务成功启动、启动失败、错过或上游没成功时；只通知，HTTP 钩子失败会重试，结果记在计划上'),
}

export const eventHint = (e: HookEventName) => HINTS[e]()

/**
 * 「各 CLI 的事件」里一个 CLI 缺了哪些事件、为什么（四个能装的都装得上时为空）：缺的事件没有勾选框，
 * 不直接写出来的话那一行就是空的，看不出是版本太低还是这个 CLI 本来就不支持
 */
export function missingEventsNote(can: HookEventName[], tooOld: { event: HookEventName; min: string }[]): string {
  if (!tooOld.length) return can.length ? '' : t('这个 CLI 没有能装的钩子事件，只有一轮结束后的提醒兜底')
  const mins = new Set(tooOld.map((x) => x.min))
  if (!can.length && mins.size === 1)
    return t('版本太低，要 {min} 以上才能装钩子；更新以后在这里选要用的事件', { min: tooOld[0].min })
  const list = tooOld.map((x) => t('{event}要 {min} 以上', { event: eventLabel(x.event), min: x.min }))
  return t('版本太低，这些事件装不上：{list}', { list: list.join(t('、')) })
}

export const HOOK_EVENTS = Object.keys(LABELS) as HookEventName[]
