/**
 * 一轮对话开始时问开着的插件要不要挂工具（ADR 0059）。从 runner.ts 拆出（那个文件到了行数上限）。
 * 插件工具要用户确认时（McpCallContext.confirm，插件接口 2）走面板自己的请求卡片（plugin-confirm.ts），
 * 这一轮结束还没回答的跟着作废，停止对话时也一起收起
 */
import type { Agent } from '../../shared/schema.ts'
import { makeAlert } from '../../shared/alerts.ts'
import { t } from '../../shared/i18n.ts'
import { includedAgents } from '../../shared/agents/role.ts'
import { taskPlugin } from '../../shared/task.ts'
import { convKind } from '../../shared/conv-mode.ts'
import { pluginToolsForRun } from '../plugins/index.ts'
import type { ParentAsk, PluginConfirm } from '../plugins/sdk.ts'
import { addRunAsk } from '../../shared/bug/run-asks.ts'
import type { PluginRunHooks } from '../plugins/mcp.ts'
import { dropOwnRequests } from './panel-requests.ts'
import { pluginConfirm } from './plugin-confirm.ts'
import { userWordsOf } from '../../shared/review/user-words.ts'
import { systemNote } from './recovery.ts'
import { pluginProgress } from '../plugins/progress.ts'
import { deferredChangeNote } from '../../shared/plugins/deferred-tools.ts'
import { rememberPlugins } from '../../shared/prompt/delta.ts'
import { TURN_TAKEN } from './event-kinds.ts'
import type { CliEvent } from './parsers.ts'
import type { RealContext } from './real-context.ts'

/**
 * 会话知道哪些插件服务有工具收进了 more_tools（Task.promptSent[会话].plugins）：续接时变了就补一句，并记下现在的样子。
 * - 在 CLI 收下这一轮时记，不在拼输入时记（和 trackSystem 同一条规矩）：进程没起来、断网自动重跑时那句话没到模型手里，
 *   记了之后就再也不说，模型照旧名字直接调，只会得到「没有这个工具」；
 * - 新会话不用补（用法说明本来就是现在这一版），只记；没有收起来的、以前也没记过的一个字不多、什么都不写；
 * - 这一轮没挂上的服务（插件出错、项目里关掉了）保持原来的记录：没挂上不等于又直接列出了；
 * - 从中间分叉（撤回重说）：说过的那句可能在被退掉的那几轮里，再说一次
 */
export function trackDeferred(o: {
  task: Pick<RealContext['task'], 'promptSent'>
  sessionKey: string
  resume: boolean
  fork: boolean
  servers: { name: string; more?: unknown }[]
}): { note: string; onEvent: (apply: (ev: CliEvent) => void) => (ev: CliEvent) => void } {
  const { task, sessionKey, servers } = o
  const before = task.promptSent?.[sessionKey]?.plugins ?? []
  const now = [
    ...before.filter((x) => !servers.some((s) => s.name === x)),
    ...servers.filter((s) => s.more).map((s) => s.name),
  ]
  const known = o.fork ? before.filter((x) => !servers.some((s) => s.name === x && s.more)) : before
  let done = before.length === now.length && now.every((x) => before.includes(x))
  return {
    note: o.resume ? deferredChangeNote(known, now) : '',
    onEvent: (apply) => (ev) => {
      apply(ev)
      if (done || !TURN_TAKEN.has(ev.type)) return
      done = true
      task.promptSent = rememberPlugins(task.promptSent, sessionKey, now)
    },
  }
}

export async function pluginRunTools(
  ctx: RealContext,
  run: {
    agent: Agent
    resume: boolean
    /** 从会话中间分叉（撤回重说） */
    fork: boolean
    cwd: string
    step: string
    agentId: string
    /** 用户直接在聊的对话（不是派出的子任务、工作流节点），见 PluginRun.conversation */
    conversation: boolean
    /** 父对话模式：这一轮就是能分派子对话的父对话本身时才有，见 PluginRun.parentMode */
    parentMode?: string
    /** 会话键（Task.sessions 的键）：记这个会话知道哪些工具收起来了 */
    sessionKey: string
    /** 这一轮的角色参数（PluginRun.params） */
    params: Record<string, unknown>
  },
  /** 插件改文件类工具的守卫和改动记录（插件接口 3，见 server/plugins/mcp.ts 的 PluginRunHooks） */
  hooks?: Omit<PluginRunHooks, 'cwd'>,
) {
  const { task } = ctx
  const own = new Set<string>()
  const confirm = (req: PluginConfirm, signal?: AbortSignal) => pluginConfirm(ctx, run, req, own, signal)
  const r = await pluginToolsForRun(
    {
      taskId: task.id,
      parentTaskId: task.parentTaskId,
      pluginTask: taskPlugin(task),
      projectId: task.projectId,
      // agent（项目里的对话、子对话）、chat（Chat 页）、workflow，存的就是插件接口说的这三种
      mode: task.mode,
      kind: convKind(task),
      conversation: run.conversation,
      ...(run.parentMode && { parentMode: run.parentMode }),
      cwd: run.cwd,
      agentName: run.agent.name,
      skills: [
        ...new Set([...run.agent.skills, ...includedAgents(run.agent, ctx.agents).flatMap((x) => x.agent.skills)]),
      ],
      resume: run.resume,
      params: run.params,
    },
    confirm,
    {
      cwd: run.cwd,
      progress: (server, tool, text) => {
        if (pluginProgress(task, server, tool, text)) ctx.changed()
      },
      // 每次调用现取：用户在这一轮里插的话也算（插件接口 17）
      userWords: () =>
        userWordsOf(task).map((w) => ({ text: w.text, at: w.at, ...(w.quoted ? { quoted: true } : {}) })),
      ...hooks,
    },
  )
  // 插件的提示（例如「UE 桥接可以更新」）：只在新会话开头显示一次，续接的会话不再重复
  if (!run.resume)
    for (const n of r.notices)
      task.messages.push(
        systemNote(ctx.newId(), run.agentId, run.step, t('插件「{name}」：{text}', { name: n.name, text: n.text })),
      )
  // 插件没挂上工具（出错、超时）：对话里写一行警告，不然 Agent 只会说没有这个工具，用户不知道为什么
  if (r.errors.length) {
    const names = r.errors.map((e) => e.name).join(t('、'))
    task.messages.push({
      ...systemNote(
        ctx.newId(),
        run.agentId,
        run.step,
        t('插件「{names}」这一轮没有挂上工具，这个对话暂时用不了它们。', { names }),
      ),
      alert: makeAlert('warn', r.errors.map((e) => `${e.name}（${e.id}）：${e.error}`).join('\n'), 'plugin'),
    })
    ctx.changed(true)
  }
  const deferred = trackDeferred({ ...run, task, servers: r.servers })
  return {
    ...r,
    turnNote: [deferred.note, r.turnNote].filter(Boolean).join('\n\n'),
    /** 包住这一轮的事件处理：CLI 收下了才记账 */
    onEvent: deferred.onEvent,
    /** aborted：这一轮是被停掉的（插件的 onEnd 据此决定收不收口） */
    close: (aborted = false) => {
      r.close(aborted)
      dropOwnRequests(task, own)
    },
  }
}

/**
 * 插件的 ctx.askParent（插件接口 22，ADR 0093）：子对话把只能主对话做的事（跑测试脚本）交上去，主对话的 AI 马上处理。
 * 用户报的 Bug 子对话带了脚本时记一条请求，主对话跑完这份脚本面板自动交回结论（server/tasks/run-asks.ts）
 */
export async function askParentRun(ctx: RealContext, req: ParentAsk): Promise<{ ok: boolean; info: string }> {
  const text = String(req?.text ?? '').trim()
  if (!ctx.messageParent) return { ok: false, info: '这个对话没有父对话：自己做' }
  if (!text) return { ok: false, info: 'askParent 没写 text：写清要主对话做什么、怎么做' }
  const scenario = typeof req.scenario === 'string' ? req.scenario.trim() : ''
  if (scenario && ctx.task.bug?.kind === 'report') {
    addRunAsk(
      ctx.task.bug,
      {
        scenario,
        ...(req.expect === 'red' || req.expect === 'green' ? { expect: req.expect } : {}),
        why: String(req.why ?? '').slice(0, 500),
      },
      ctx.newId(),
    )
    ctx.changed(true)
  }
  return ctx.messageParent(text, false, undefined, 'question', 'run')
}
