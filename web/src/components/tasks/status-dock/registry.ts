/**
 * 输入框上方状态条（StatusDock）的项目注册表（ADR 0097 二期，用户 2026-12-04 选方案 A「一行摘要」）。
 * 计划、待办、放行规则、子任务、子对话、独立分支都注册成一项，状态条按 order 排成一行；
 * 插件对话类型要在这里放自己的状态，也是注册一项，不在 ConversationDock 里另加一行。
 */
import type { ReactNode } from 'react'
import type { Task } from '@shared/schema'
import type { TaskPage } from '@/lib/api'
import type { ChildSummary } from '../child-line'

/** 一项渲染时拿得到的东西：对话本身和子对话那几个入口（ConversationDock 传进来） */
export interface StatusDockCtx {
  task: TaskPage
  /** 父对话里才有：右栏和子对话自己的页面不列子对话 */
  kids: ChildSummary[]
  helpers?: { task: Task; ids: string[]; teamNames: Set<string> }
  openChild: string
  onOpenChild: (id: string) => void
  onCloseChild: () => void
  onResumeChild: (id: string) => void
  /** 在等这个对话的别的对话（shared/conv-watch 的 waitersOf，ADR 0098）；不给就不显示 */
  waitedBy?: { id: string; title: string; wait: import('@shared/conv-watch').ConvWait }[]
  /** 打开在等它的那个对话 */
  onOpenTask?: (id: string) => void
}

export interface StatusDockItem {
  /** 也写在这一项外层的 data-status-row 上（界面检查按它找） */
  id: string
  /** 从小到大从左往右排；end 的那一批靠右，同样按 order 排 */
  order: number
  side?: 'start' | 'end'
  /** 一行放不下时先压它（子任务、子对话这种后面带说明文字、能截断的）；不给的项保持原宽 */
  shrink?: boolean
  /** 这一项有没有东西要显示：只看数据，不调 hook（状态条要先知道是不是整条都空） */
  show: (ctx: StatusDockCtx) => boolean
  render: (ctx: StatusDockCtx) => ReactNode
}

const items = new Map<string, StatusDockItem>()

/** 注册一项（同 id 后注册的覆盖先注册的）；返回取消注册的函数，插件卸载时调用 */
export function registerStatusItem(item: StatusDockItem): () => void {
  items.set(item.id, item)
  return () => {
    if (items.get(item.id) === item) items.delete(item.id)
  }
}

/** 这一刻要显示的项：按 side、order 排好 */
export function shownStatusItems(ctx: StatusDockCtx): { start: StatusDockItem[]; end: StatusDockItem[] } {
  const list = [...items.values()].filter((x) => x.show(ctx)).sort((a, b) => a.order - b.order)
  return { start: list.filter((x) => x.side !== 'end'), end: list.filter((x) => x.side === 'end') }
}
