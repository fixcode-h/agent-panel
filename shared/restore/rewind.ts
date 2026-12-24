/**
 * 撤回到某条消息、从某条消息分叉：对话本身怎么截、新对话带哪些字段。
 * 正式后端（server/tasks/routes/actions/history.ts）都调这一份（重构文档第 10 条）；
 * 撤回时连文件一起撤、停掉之后开的子对话、分叉时开独立分支这些要碰磁盘和进程的，各自在后端做
 */
import { t } from '../i18n.ts'
import { endTurn } from '../task.ts'
import { grantsBefore, PUSH_RULE } from '../grants/store.ts'
import type { CliDefinition } from '../clis.ts'
import { unrelease } from '../plan/ask-first.ts'
import type { Task, TaskMessage } from '../schema.ts'

/** 用户亲手发的那条消息在第几条（工作流节点里的不算）；找不到返回 -1 */
export const userMessageIndex = (task: Pick<Task, 'messages'>, messageId: string | undefined) =>
  task.messages.findIndex((m) => m.id === messageId && m.role === 'user' && !m.step)

type TurnAt = NonNullable<TaskMessage['turn']>
const asks = (m: TaskMessage) => m.role === 'user' && !m.step

/**
 * 把这一轮在 CLI 会话里的位置记到触发它的用户消息上。from 是这一轮从哪条开始：进程启动时带着的那条，或者留着的进程后来等到的那条。
 * 留着的进程会连着处理好几条，要各记各的：以前只在进程结束时给第一条记一次、记的还是最后一条的结尾，
 * 撤回以后模型不是还记得撤掉的话，就是前面的也全忘了。
 * - 中途插话进来的和前一条在同一轮里，CLI 截不到两条中间：能用的位置只记在一条上，其余的只记会话，撤回到插话时按文字带过去；
 * - 面板消息（后台命令的结果）引出的一轮接在上一条用户消息后面，算在它那里；
 * - before（Pi）的 id 是这一轮开头那句话的，要丢掉这句时截到它之前：归最早的一条，记过就不换成后面的；
 * - 排着等下一轮的（held）还没交给 CLI，不在这一轮里：算进来的话前一条的位置就没了，它自己记的又是前一条的；
 * - 这一轮一个字没回就失败了（报不出位置）：同一个会话里以前记过的还有效，留着
 */
export function markTurn(
  messages: TaskMessage[],
  from: TaskMessage | undefined,
  at: TurnAt,
  fork: CliDefinition['fork'],
) {
  // 按 id 找：排着的消息交给进程时拿的是一份拷贝（delivery.ts 的 heldMessage），不是对话里那个对象
  const start = from ? messages.findIndex((m) => m.id === from.id) : -1
  if (start < 0) return
  const bare = { session: at.session, id: '', end: '' }
  const mine = messages.slice(start).filter((m, k) => asks(m) && (!k || m.delivery?.how !== 'held'))
  const last = mine.at(-1) ?? messages.slice(0, start).reverse().find(asks)
  if (!last) return
  const known = (m: TaskMessage) => (m.turn?.session === at.session ? m.turn : bare)
  if (fork !== 'before') {
    const was = known(last)
    for (const m of mine) m.turn = { ...bare }
    last.turn = { ...at, id: at.id || was.id, end: at.end || was.end }
    return
  }
  if (!mine.length) last.turn = { ...bare, id: known(last).id }
  mine.forEach((m, k) => (m.turn = { ...bare, id: k ? '' : known(m).id || at.id }))
}

/**
 * 第 i 条用户消息之前（不含）最近一条用户消息的那一轮，没有时为 null（留下的对话按文字带给新会话）；
 * latest：那一轮是会话的最后一轮，能把整个会话接着用。后面有撤掉过的内容（cut），或者后来换到别的会话去了
 *（撤回后接的新会话、换了 CLI、旧会话接不上），都不能整个接着用：撤掉的话又回来了，或者接到别家 CLI 的会话上
 */
export function turnBefore(task: Pick<Task, 'messages'>, i: number) {
  const prev = task.messages.slice(0, i).reverse().find(asks)
  // 答过却没记位置的，是旧版本里和前面几条共用一个进程的（见 markTurn）：前一条记的可能是它们后面的结尾，信不过
  const cut = task.messages[i]
  const unsure = !!cut && !cut.turn && task.messages.slice(i + 1).some((m) => m.role === 'agent' && !m.step)
  if (!prev?.turn || unsure) return { through: null, session: '', latest: false }
  const th = prev.turn
  const at = task.messages.indexOf(prev)
  const latest = !th.cut && !task.messages.slice(at + 1).some((m) => m.turn)
  return { through: th, session: th.session, latest }
}

/** 留下的对话最后那一轮记上「会话里它后面还有没留下的内容」（见 turnBefore 的 latest）；整个会话都留下的不用记 */
const markCut = (kept: TaskMessage[], { through, latest }: ReturnType<typeof turnBefore>) =>
  !through || latest ? kept : kept.map((m) => (m.turn === through ? { ...m, turn: { ...through, cut: true } } : m))

/**
 * 撤回到第 i 条（用户消息）之后的对话：这条和之后的都去掉，下一轮从它之前接着聊。
 * 被撤掉那几轮里建的计划作废；授权（放行规则、推送授权）是在被撤掉的那段对话里点的也跟着撤掉，下一轮需要时重新问
 */
export function rewoundTask(task: Task, i: number): Task {
  const removed = task.messages[i]
  const back = turnBefore(task, i)
  return {
    ...task,
    messages: markCut(task.messages.slice(0, i), back),
    // 第一条也能撤：前面没有用户消息时 turnBefore 一轮都不留（through 为空），下一轮开新会话
    rewind: { ...back, cut: removed.turn ?? null },
    status: 'done',
    // 停下的那一轮已经撤掉了，停下的原因也不再成立（留着的进程是撤回时关掉的）
    stopReason: undefined,
    todos: [],
    plans: unrelease(
      task.plans.filter((p) => p.createdAt < removed.at),
      removed.at,
    ),
    // 在被撤掉的那段对话里点的授权（放行规则、推送授权）跟着撤掉，之前点的保留（shared/grants/store.ts）
    grants: grantsBefore(task, removed.at),
  }
}

/**
 * 从第 i 条（用户消息）分叉出的新对话：带着到这条消息为止的对话（含它的回复），原对话不动。
 * 不含 id、时间和独立分支：由服务端给（按项目设置开分支）
 */
export function forkedTask(task: Task, i: number, newId: () => string) {
  // 留到下一条用户消息之前：这条消息和它的回复都带上
  const next = task.messages.findIndex((m, k) => k > i && m.role === 'user' && !m.step)
  const kept = task.messages.slice(0, next < 0 ? task.messages.length : next)
  const back = turnBefore(task, next < 0 ? task.messages.length : next)
  const { id: _id, createdAt: _c, updatedAt: _u, ...rest } = task
  // 原对话可能只是停在等下一句（进程留着、这一轮的账还没结）：新对话没有进程，这些不能照抄过来
  const turns = task.turns.map((x) => ({ ...x }))
  for (const x of turns) endTurn(task, x, 'done', Date.parse(task.turnDoneAt || task.updatedAt) || undefined)
  const agents = Object.fromEntries(
    Object.entries(task.usage.agents).map(([k, v]) => [k, { ...v, tps: 0, lastTps: 0, outputTokens: 0, genMs: 0 }]),
  )
  return {
    ...rest,
    title: t('{title}（分叉）', { title: task.title }).slice(0, 80),
    autoTitle: false,
    // 消息 id 换新的，免得两个任务里的消息 id 相同
    messages: markCut(kept, back).map((m) => ({ ...m, id: newId() })),
    // 下一条用户消息那一轮是丢掉的第一轮：只能分叉到某一轮之前的 CLI 按它截
    rewind: { ...back, cut: next < 0 ? null : (task.messages[next].turn ?? null) },
    status: 'done' as const,
    stopReason: undefined,
    working: false,
    awaitingUser: false,
    prewarming: false,
    apiWait: undefined,
    turns,
    runMs: 0,
    runStartedAt: '',
    waitStartedAt: '',
    idleWaitAt: '',
    requests: [],
    todos: [],
    archived: undefined,
    // 撤回时截掉的几轮是原对话的事：留下的文件归它，合没合回也按它的分支算
    ...(task.child?.cutTurns && { child: { ...task.child, cutTurns: undefined } }),
    // 推送授权只对点它的那个对话有效：分叉出来的是新对话，需要推送时重新问一次
    grants: {
      rules: (next < 0 ? (task.grants?.rules ?? []) : grantsBefore(task, task.messages[next].at).rules).filter(
        (g) => g.rule !== PUSH_RULE,
      ),
    },
    usage: { agents, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 },
  }
}
