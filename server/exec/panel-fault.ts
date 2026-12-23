/**
 * 面板自己的工具（含插件带的）连着没调成时，告诉两边（用户 2026-12-23）：对话里给用户留一条「可能是面板的问题」、带导出对话的入口，
 * 同时让正在跑的 Agent 别再重试。算不算、第几次在 server/hooks/tool-after-hints.ts 的 panelFaultHint，这里只接事件流、写消息、插话。
 *
 * 为什么走事件流和插话，不走工具后钩子：Codex 的工具后钩子报不出失败，连不上、被 CLI 拒掉的调用两家都不触发钩子；
 * 事件流和插话（Claude Code 的 user 消息、Codex 的 turn/steer）两家都有，同一条路对谁都生效
 */
import { makeAlert, PANEL_FAULT_ALERT } from '../../shared/alerts.ts'
import { t } from '../../shared/i18n.ts'
import type { Task, ToolUse } from '../../shared/schema.ts'
import { toolTitle } from '../../shared/tool-names.ts'
import { panelFaultHint } from '../hooks/tool-after-hints.ts'
import { log } from '../log.ts'
import { taskLog } from '../tasks/log.ts'
import { refusedTitle } from './deny-advice.ts'
import type { RealContext } from './real-context.ts'
import { systemNote } from './recovery.ts'
import type { RunState } from './run-state.ts'
import { steerNote } from './steer-note.ts'

export interface FaultWatchDeps {
  ctx: Pick<RealContext, 'newId' | 'changed' | 'signal'>
  task: Task
  st: Pick<RunState, 'cur' | 'control' | 'finished'>
  step: string
  agentId: string
}

/** 一个工具跑完（成功或失败）就交给它看一次 */
export function createFaultWatch({ ctx, task, st, step, agentId }: FaultWatchDeps) {
  return (tool: ToolUse) => {
    // 用户点了停止：没跑完的调用被掐断，报的也是连接断开，不是面板坏了
    if (ctx.signal.aborted) return
    const hit = panelFaultHint(task.id, tool, (own) => refusedTitle(task, `mcp__${own.server}__${own.tool}`))
    if (!hit) return
    const names = hit.tools.map((x) => toolTitle(x, hit.server)).join(t('、'))
    const msg = {
      ...systemNote(
        ctx.newId(),
        agentId,
        step,
        t('「{names}」连着 {n} 次没调成，已让 Agent 别再重试、换个办法或来问你', { names, n: hit.n }),
      ),
      alert: makeAlert('warn', `${PANEL_FAULT_ALERT}${hit.tools.join('、')}\n${hit.error}`, 'panel'),
    }
    task.messages.push(msg)
    // 之后的输出另起一条，排在这条提示后面
    st.cur = undefined
    log.warn('mcp', '面板工具连着没调成', { task: task.id, server: hit.server, tools: hit.tools, error: hit.error })
    taskLog(task.id, '面板工具连着没调成，给用户留了提示', { tools: hit.tools, n: hit.n })
    const told = st.finished || !st.control ? Promise.resolve(false) : st.control.steer(tellAgent(hit.tip))
    void told
      .catch(() => false)
      .then((ok) => {
        if (ok) return
        // 没有插话通道的 CLI、这一轮刚好结束：照实说，用户自己决定要不要告诉它
        msg.text = t('「{names}」连着 {n} 次没调成；没能提醒到 Agent，它还在重试的话直接告诉它换个办法', {
          names,
          n: hit.n,
        })
        ctx.changed(true)
      })
  }
}

/** 插话在 CLI 那边是一条用户消息：写明是面板发的，不是用户补充要求 */
const tellAgent = (tip: string) => steerNote(tip, { chat: true, fromParent: true })
