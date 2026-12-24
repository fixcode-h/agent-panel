/**
 * 对一条对话做操作的接口契约（写法见 ./define.ts）：改属性、停止 / 继续、分叉、压缩、评审、独立分支、
 * 回答 Agent 的请求。服务端在 server/tasks/ 下各自的路由文件里。
 *
 * 这些接口大多返回改完的那份任务：带 `summary=1` 查询参数时只回摘要（不带整段对话），侧栏和列表用；
 * 不带时回完整任务，对话页用。两种都按 tasks.ts 的 TaskShape 查界面必读的那几项
 */
import { z } from 'zod'
import { RequestAnswer, TaskPatch, TaskSeenResult, type Task } from '../schema.ts'
import { endpoint, shaped } from './define.ts'
import { TaskShape } from './tasks.ts'

const TaskRes = shaped<Task>(TaskShape)
const Empty = z.object({})

/** 交给父对话决定时到底叫没叫起来：没叫起来时卡片上要把原因显示给用户 */
export type ChildAskNudge = { ok: true; how: string } | { ok: false; error: string }

/** 撤掉之后还要告诉用户的：left 是没有留底、没动的文件；note 是文件写回去了、P4 那边没跟上的原因；resolve 是 P4 里还要先 resolve 才能提交的 */
export interface UndoRest {
  left?: string[]
  note?: string
  resolve?: string[]
}
/** 撤销的结果：撤掉了哪些文件，或者哪些文件撤不干净 */
export type RevertResult =
  ({ ok: true; task: Task; files: string[] } & UndoRest) | { ok: false; conflicts: { path: string; reason: string }[] }
const Reverted = shaped<RevertResult>(z.looseObject({ ok: z.boolean() }))

export const taskActionsContract = {
  /** 改名、归档、置顶、解决标记、提问开关、执行配置……都走这一个 */
  patch: endpoint({ method: 'PATCH', path: '/tasks/:id', body: TaskPatch, res: TaskRes }),
  /** 查询参数 force=1：不等这一轮收尾直接结束进程 */
  stop: endpoint({ method: 'POST', path: '/tasks/:id/stop', res: TaskRes }),
  /** latest：接着 CLI 最近的那个会话，而不是面板记下的会话 */
  resume: endpoint({
    method: 'POST',
    path: '/tasks/:id/resume',
    // model、efforts：「换个模型重试」时带上，服务端占住执行位之后改模型再重发。
    // auto：面板自己接着跑的（到点、重启后自动继续），不是用户点的「继续」：只把被打断的那一轮接上，
    // 计划停在「先问用户」、用户放行过「先停在这里」的都不解除
    body: z.object({
      latest: z.boolean(),
      model: z.string().optional(),
      efforts: z.array(z.string()).optional(),
      auto: z.boolean().optional(),
    }),
    res: TaskRes,
  }),
  /** 打开旧对话时在后台用 --resume 启动，先停在等下一句上 */
  prewarm: endpoint({ method: 'POST', path: '/tasks/:id/prewarm', res: TaskRes }),
  fork: endpoint({ method: 'POST', path: '/tasks/:id/fork', body: z.object({ messageId: z.string() }), res: TaskRes }),
  compact: endpoint({ method: 'POST', path: '/tasks/:id/compact', body: Empty, res: TaskRes }),
  /** base 不给时按对话记下的基线评审 */
  review: endpoint({
    method: 'POST',
    path: '/tasks/:id/review',
    body: z.object({ base: z.string().optional() }),
    res: TaskRes,
  }),
  endFlow: endpoint({ method: 'POST', path: '/tasks/:id/end-flow', body: Empty, res: TaskRes }),
  stopSubtask: endpoint({
    method: 'POST',
    path: '/tasks/:id/subtasks/stop',
    body: z.object({ step: z.string() }),
    res: TaskRes,
  }),
  stopRun: endpoint({ method: 'POST', path: '/tasks/:id/runs/stop', body: Empty, res: TaskRes }),
  /** 对话菜单「激活 Agent」：不发消息，先把 CLI 拉起来停在等下一句上 */
  activateAgent: endpoint({ method: 'POST', path: '/tasks/:id/agent/activate', body: Empty, res: TaskRes }),
  /** 对话菜单「关闭 Agent」：结束 CLI 进程，对话留着 */
  closeAgent: endpoint({ method: 'POST', path: '/tasks/:id/agent/close', body: Empty, res: TaskRes }),
  revertFile: endpoint({
    method: 'POST',
    path: '/tasks/:id/revert',
    body: z.object({ path: z.string() }),
    res: Reverted,
  }),
  isolate: endpoint({ method: 'POST', path: '/tasks/:id/isolate', body: Empty, res: TaskRes }),
  mergeWorktree: endpoint({
    method: 'POST',
    path: '/tasks/:id/worktree/merge',
    body: Empty,
    res: z.object({ task: TaskRes, into: z.string() }),
  }),
  discardWorktree: endpoint({ method: 'POST', path: '/tasks/:id/worktree/discard', body: Empty, res: TaskRes }),
  /** 回答 Agent 的请求：允许 / 拒绝一个操作，或者回答问题 */
  answerRequest: endpoint({ method: 'POST', path: '/tasks/:id/requests/:rid', body: RequestAnswer, res: TaskRes }),
  /** 子对话请父对话决定的提问：直接回答，或者交给父对话的 AI 决定 */
  answerChildAsk: endpoint({
    method: 'POST',
    path: '/tasks/:id/child-asks/:mid',
    body: z.object({ answer: z.string(), delegate: z.boolean() }),
    res: z.object({
      task: TaskRes,
      nudge: shaped<ChildAskNudge | undefined>(z.looseObject({ ok: z.boolean() }).optional()),
    }),
  }),
  /**
   * 工作流运行停下以后才回答「待你决定」：按这个选择再做一次（shared/flow/ask-again.ts）。
   * to 是实际走的路：rerun 退回到提问的节点重跑，owner 发给了发起它的对话；做不到时报错写清原因，不标成已回答
   */
  flowAskAgain: endpoint({
    method: 'POST',
    path: '/tasks/:id/flow-ask/:mid/again',
    body: z.object({ answers: z.array(z.string().trim().min(1).max(20000)).min(1).max(20) }),
    res: z.object({ task: TaskRes, to: z.enum(['rerun', 'owner']) }),
  }),
  /** 子对话请用户决定的提问，用户点了关闭：都不回答，子对话终止 */
  closeParentAsks: endpoint({ method: 'POST', path: '/tasks/:id/parent-asks/close', res: TaskRes }),
  /** 节点确认交给父对话决定 */
  delegateRun: endpoint({
    method: 'POST',
    path: '/tasks/:id/delegate',
    body: Empty,
    res: z.object({ ok: z.boolean(), info: z.string() }),
  }),
  /** 用户打开了这个对话：只回「看到哪」，整份对话不再传回来 */
  markSeen: endpoint({ method: 'POST', path: '/tasks/:id/seen', body: Empty, res: TaskSeenResult }),
  /** 对话页还开着：CLI 才能停在等下一句的工具上 */
  presence: endpoint({
    method: 'POST',
    path: '/tasks/:id/presence',
    body: z.object({ viewerId: z.string(), active: z.boolean() }),
    res: z.void(),
  }),
  /** 撤销改动卡片里的改动；scope 是 round 时只撤这一轮。有文件撤不干净时 ok 为 false，列出冲突的文件，一个都没动 */
  convRevert: endpoint({
    method: 'POST',
    path: '/tasks/:id/conv-revert',
    body: z.object({ scope: z.enum(['conv', 'round']) }),
    res: Reverted,
  }),
  /** 撤销一轮的改动（msg 是这一轮的消息 id） */
  turnRevert: endpoint({
    method: 'POST',
    path: '/tasks/:id/turn-revert',
    body: z.object({ msg: z.string() }),
    res: Reverted,
  }),
}
