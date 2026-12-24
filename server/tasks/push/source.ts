import { setTimeout as delay } from 'node:timers/promises'
import type { Task, TaskMessage } from '../../../shared/schema.ts'
import { liteMessages, messageStamp, taskMessageRev, taskRevOffset } from '../../../shared/task.ts'
import type { TaskPush, TaskPushMeta } from '../../../shared/live/task-push.ts'
import type { TasksScope } from '../scope.ts'
import type { TaskWithLive } from '../live.ts'
import { currentTask } from '../read.ts'
import { onTaskChange } from '../store.ts'
import { metaChange, seeMeta, type MetaSeen } from './meta.ts'

/** 执行中多久看一次有没有变化 */
const BUSY_MS = 200
/** 没在执行时慢一些；追加要求开始执行后很快就能跟上 */
const IDLE_MS = 1000
/** 多久全量核对一次消息指纹（见 PushState.shapes） */
const VERIFY_MS = 2000

/** 已经推给这个页面的是什么样：下一次只推和它不同的部分 */
interface PushState {
  /** 第一包发过没有 */
  sent: boolean
  /** 消息 id → 指纹 */
  stamps: Map<string, string>
  /**
   * 每条消息的骨架（长度、工具数、状态，不含工具输出内容）。完整指纹要把每段工具输出过一遍哈希，
   * 执行中每 200ms 对全部消息算一遍、再乘上开着的标签页数，长任务会一直占着事件循环：
   * 骨架没变的旧消息沿用上次的结果，只有最后一条和骨架变了的才算完整指纹；
   * 隔一会儿全量核对一次，兜住「长度不变、内容换了」的工具输出
   */
  shapes: Map<string, string>
  verifiedAt: number
  /** 任务本身（不含消息） */
  meta: MetaSeen
  /** 上次比较时的键：没变就什么都不算（见 keyOf） */
  seen: string
}

const newState = (): PushState => ({
  sent: false,
  stamps: new Map(),
  shapes: new Map(),
  verifiedAt: 0,
  meta: { fields: new Map(), steps: [] },
  seen: '',
})

/**
 * 没有变化时什么都不比较：长任务的消息很多，每次都逐条比较、序列化会拖慢整个服务。
 * 运行时状态（live）整份进比较键：状态、后台命令、子对话计数、CLI 存活任何一项变了都要推，它们不一定改任务本身。
 * # 后面是不在执行时的比较键（只用任务本身的更新时间和 live），不读对话就能比
 */
const idleKey = (updatedAt: string, live: unknown) => `${updatedAt}|${JSON.stringify(live)}`
const keyOf = (t: TaskWithLive, rev?: number) =>
  `${rev === undefined ? '' : `${rev}|`}${t.messages.length}#${idleKey(t.updatedAt, t.live)}`

/**
 * 没在执行的对话先只看任务本身：完整对话在内存里只留十几个，被挤出去后每秒都 current() 一次
 * 就是每秒从磁盘重读、校验一遍几 MB 的对话；没变就不用读
 */
async function idleSame(s: TasksScope, id: string, st: PushState) {
  const head = await s.store.peek(id)
  if (!head) return false
  return idleKey(head.updatedAt, await s.liveOf(head)) === st.seen.slice(st.seen.indexOf('#') + 1)
}

/** 记下「页面手上现在是这些消息」 */
function remember(st: PushState, messages: TaskMessage[], meta: TaskPushMeta) {
  st.sent = true
  st.meta = seeMeta(meta)
  st.stamps = new Map(messages.map((x) => [x.id, messageStamp(x)]))
  st.shapes = new Map(messages.map((x) => [x.id, messageStamp(x, false)]))
}

/** 和上次推的比，哪些消息要重发（新增的也算） */
function changedMessages(st: PushState, messages: TaskMessage[]) {
  const now = Date.now()
  const verify = now - st.verifiedAt >= VERIFY_MS
  if (verify) st.verifiedAt = now
  const last = messages.length - 1
  return messages.filter((x, i) => {
    const shape = messageStamp(x, false)
    if (!verify && i !== last && st.shapes.get(x.id) === shape) return false
    st.shapes.set(x.id, shape)
    const stamp = messageStamp(x)
    if (st.stamps.get(x.id) === stamp) return false
    st.stamps.set(x.id, stamp)
    return true
  })
}

/**
 * 这一次要推什么；没有要推的返回 null。st 在这里就改成「推过了」：执行中的消息是就地改的，
 * 等发送完再记指纹的话，页面收得慢时发送途中的变化会被当成已经推过，再也不补
 */
function nextPacket(st: PushState, t: TaskWithLive, rev: string): TaskPush | null {
  const { messages, ...meta } = t
  // 版本按「推给页面的样子」算，不按现在的内容算：核对还没轮到的变化，页面手上就是旧的
  const version = () => taskMessageRev(messages, (m) => st.stamps.get(m.id) ?? '')
  if (!st.sent) {
    // 第一包：手上那份对话能对上前缀时只补发后面的消息，不用整份重传。
    // 从手上那条开始补（它可能还在变）；任务本身整份重发
    const offset = taskRevOffset(messages, rev)
    remember(st, messages, meta)
    if (offset >= 0)
      return { kind: 'patch', rev: version(), meta, messages: messages.slice(offset), total: messages.length }
    return { kind: 'full', rev: version(), task: { ...t, messages: liteMessages(messages) } }
  }
  // 有消息被删掉（返工时重跑的节点）就整个重发，其余情况只发新增和变化的消息。
  // 整份推送时更早的长工具输出只给开头，页面要看全文时再按 outputCut 去取（见 liteMessages）
  const ids = new Set(messages.map((x) => x.id))
  if ([...st.stamps.keys()].some((k) => !ids.has(k))) {
    remember(st, messages, meta)
    return { kind: 'full', rev: version(), task: { ...t, messages: liteMessages(messages) } }
  }
  const changed = changedMessages(st, messages)
  const change = metaChange(st.meta, meta)
  if (!changed.length && !change) return null
  return {
    kind: 'patch',
    rev: version(),
    change: change ?? { set: {}, unset: [], steps: [] },
    messages: changed,
    total: messages.length,
  }
}

/**
 * 一个对话的推送源：先发一次完整任务（或者从 rev 起的增量），之后只发有变化的部分，直到 signal 中止或对话没了。
 *
 * send 要等页面真的收下才返回：下一次比较在它之后，页面收得慢时攒下的变化合成一个包，路上同时最多一个，
 * 不会越积越多。send 必须在返回之前就把数据序列化好（消息是就地改的）
 */
export async function pushTask(
  s: TasksScope,
  id: string,
  rev: string,
  send: (p: TaskPush) => Promise<void>,
  signal: AbortSignal,
) {
  const st = newState()
  const wait = (ms: number) => delay(ms, undefined, { signal }).catch(() => {})
  // 写回时特意没动更新时间的（合回父对话的记号）：没在执行的对话光比更新时间认不出来，开着的页面一直是旧的
  let wrote = false
  const off = onTaskChange((_old, _now, next) => {
    if (next.id === id) wrote = true
  })
  try {
    while (!signal.aborted) {
      const e = s.live.get(id)
      if (!e && st.sent && !wrote && (await idleSame(s, id, st))) {
        await wait(IDLE_MS)
        continue
      }
      const dirty = wrote
      wrote = false
      const cur: Task | null = await currentTask(s, id)
      if (signal.aborted) return
      if (!cur) return void (await send({ kind: 'gone' }))
      const t = await s.withLive(cur)
      if (signal.aborted) return
      const key = keyOf(t, e?.rev)
      if (!st.sent || dirty || key !== st.seen) {
        st.seen = key
        const p = nextPacket(st, t, rev)
        if (p) await send(p)
      }
      await wait(s.live.has(id) ? BUSY_MS : IDLE_MS)
    }
  } finally {
    off()
  }
}
