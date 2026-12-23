import type { Task } from '../../shared/schema.ts'
import { taskDeleted } from '../../shared/task.ts'
import type { TaskLive } from '../../shared/live/task-live.ts'
import type { ChangedSignal } from '../../shared/live/changed.ts'
import { taskRowKey, type TasksChanged } from '../../shared/live/task-row.ts'
import { log } from '../log.ts'
import type { PageFeed } from '../page-events.ts'
import type { TasksScope } from './scope.ts'
import { freshTask } from './read.ts'
import { taskCliAlive } from '../exec/process.ts'

/** 全局事件流多久比一次：和以前列表轮询（2.5 秒）比，变化最多晚 1 秒到 */
const EVENTS_TICK_MS = 1000
/** 同一个父对话「子对话变了」最密多久通知一次：以前子对话栏在跑时 4 秒问一次 */
const CHILDREN_EVERY_MS = 3000
/**
 * 列表里只有更新时间变了时，最密多久让页面重拉一次：有对话在输出时每秒都变，对话多的时候一份列表有上兆，
 * 每个页面每秒拉一次、解析一次，而页面上看得到的只是「刚刚」。状态、标题、增删这些变了照旧马上通知
 */
const TOUCHED_EVERY_MS = 3000

/**
 * 一次比较的结果：列表的两份指纹（变了页面就重新拉列表）和每个顶层对话的 live。
 * 只算顶层对话：侧栏、项目首页、标签页计数只列它们；子对话的 live 由打开的对话页各自的推送带。
 * 另外两份指纹给以前靠页面轮询的数据用（变了只发一条「重取」通知，shared/live/changed.ts）：
 * 父对话名下的工作流运行（按父对话分）、用户报的 Bug
 */
interface Snapshot {
  /** 每一行除更新时间以外的样子（shared/live/task-row.ts）：变了马上通知 */
  rows: string
  /** 每一行的更新时间：只有它变时放慢通知 */
  touched: string
  lives: Map<string, string>
  /** 父对话 id → 它名下工作流运行的指纹 */
  runs: Map<string, string>
  bugs: string
  /** 父对话 id → 它名下子对话的指纹（子对话栏一行里会变的东西） */
  kids: Map<string, string>
}

/**
 * 全局事件流（重构文档第 8 条）：挂在页面事件流 /api/app/events 上（server/page-events.ts，一个页面只开一条），推
 * - `tasks`：任务列表变了（新建、删除、改名、状态），页面重新拉一次列表（带 ETag）；只有更新时间变时几秒一次；
 * - `live`：顶层对话的运行时状态变了（server/tasks/live.ts 算的 TaskLive），只发变了的那几个；
 * - `changed`：名下的工作流运行、Bug 列表、子对话列表变了，页面里用到的地方重取（以前各自 3 秒 / 4 秒 / 15 秒轮询）。
 * 以前列表靠有任务在跑时每 2.5 秒轮询一次，进程退出、后台命令结束这类不改任务本身的变化要等下一次轮询。
 *
 * 比较只在一个定时器里做（不管开了几个页面）：有页面连着时每秒比一次，都断开了就停掉。
 * 断线时 EventSource 会自己重连，重连上的第一包带全部 live，页面再重新拉一次列表兜底（见 web/src/lib/live/events.ts）
 */
export function createTaskFeed(s: TasksScope): PageFeed {
  const conns = new Set<Outbox>()
  let last: Snapshot | null = null
  let timer: ReturnType<typeof setInterval> | null = null
  let ticking = false

  /** 当前的列表指纹和每个顶层对话的 live（按内存里正在跑的那份算，和列表接口同一个口径） */
  async function snapshot(): Promise<Snapshot> {
    const every = (await s.store.list()).filter((t) => !taskDeleted(t)).map((t) => freshTask(s, t))
    const all = every.filter((t) => !t.parentTaskId && !t.flowRun?.owner)
    const rows = all.map(taskRowKey).join('\n')
    const touched = all.map((t) => t.updatedAt).join('\n')
    const lives = new Map<string, string>()
    for (const t of all) lives.set(t.id, JSON.stringify(await s.liveOf(t)))
    const runs = new Map<string, string>()
    for (const t of every) {
      const owner = t.flowRun?.owner
      if (owner) runs.set(owner, `${runs.get(owner) ?? ''}${t.id}|${t.updatedAt}|${t.status}\n`)
    }
    // Bug 视图的状态也看运行时事实（进程还在不在、等谁），所以带上 live；Bug 一般就几条，不值得另起定时器
    // 行里还显示父对话的标题，父对话改名也要算
    const titles = new Map(every.map((t) => [t.id, t.title]))
    const bugs: string[] = []
    for (const t of every)
      if (t.bug?.kind === 'report')
        bugs.push(`${listKey(t)}|${titles.get(t.parentTaskId ?? '') ?? ''}|${JSON.stringify(await s.liveOf(t))}`)
    // 子对话栏：记录本身（状态、更新时间）加上不落盘的两样（进程在不在、后台命令几条）。
    // 独立分支的 git 结果不在这里比，它回来时 children-routes.ts 单独通知
    const kids = new Map<string, string>()
    for (const t of every) {
      const p = t.parentTaskId
      if (p) kids.set(p, `${kids.get(p) ?? ''}${listKey(t)}|${taskCliAlive(t.id) ? 1 : 0}|${s.pendingJobs(t.id)}\n`)
    }
    return { rows, touched, lives, runs, bugs: bugs.join('\n'), kids }
  }

  async function tick() {
    if (ticking || !conns.size) return
    ticking = true
    try {
      const now = await snapshot()
      const prev = last
      last = now
      if (!prev) return
      const changed = liveDiff(prev, now)
      const events: FeedEvent[] = []
      const list = listChange(prev, now)
      if (list) events.push(['tasks', list])
      if (Object.keys(changed).length) events.push(['live', changed])
      // 运行没了（删掉、换了父对话）也算变：两边的父对话都要重取
      const owners = [...new Set([...now.runs.keys(), ...prev.runs.keys()])].filter(
        (o) => now.runs.get(o) !== prev.runs.get(o),
      )
      const note = (s: ChangedSignal) => events.push(['changed', s])
      if (owners.length) note({ type: 'changed', what: 'flow-runs', keys: owners })
      if (now.bugs !== prev.bugs) note({ type: 'changed', what: 'bugs' })
      const parents = dueParents(prev.kids, now.kids)
      if (parents.length) note({ type: 'changed', what: 'children', keys: parents })
      // 不等页面收下：对话的大包也走这条连接，一个页面收得慢会让所有页面的列表都停在那里
      for (const c of conns) c.put(events)
    } catch (e) {
      log.warn('events', '全局事件流比较失败', { error: (e as Error).message })
    } finally {
      ticking = false
    }
  }

  /** 上次让页面重拉列表的时刻 */
  let listSentAt = 0
  /** 列表要不要让页面重拉。更新时间还没到时候的把旧的留在 now 里，下一次比较仍然算变，不会漏掉最后一次 */
  function listChange(prev: Snapshot, now: Snapshot): TasksChanged | null {
    const minor = now.rows === prev.rows
    if (minor && now.touched === prev.touched) return null
    const at = Date.now()
    if (minor && at - listSentAt < TOUCHED_EVERY_MS) {
      now.touched = prev.touched
      return null
    }
    listSentAt = at
    return { minor }
  }

  /** 每个父对话上次通知「子对话变了」的时刻 */
  const kidsSentAt = new Map<string, number>()
  /**
   * 子对话变了的父对话里，这次该通知的：正在跑的子对话每次存盘都算变，一个父对话最密 CHILDREN_EVERY_MS 通知一次。
   * 还没到时候的把旧指纹留在 now 里，下一次比较仍然算变，不会漏掉最后一次变化
   */
  function dueParents(prev: Map<string, string>, now: Map<string, string>) {
    const at = Date.now()
    const due: string[] = []
    for (const p of new Set([...now.keys(), ...prev.keys()])) {
      if (now.get(p) === prev.get(p)) continue
      if (at - (kidsSentAt.get(p) ?? 0) >= CHILDREN_EVERY_MS) {
        kidsSentAt.set(p, at)
        due.push(p)
      } else if (prev.has(p)) now.set(p, prev.get(p)!)
      else now.delete(p)
    }
    return due
  }

  return async (send) => {
    // 第一包：所有顶层对话当下的 live，页面据此对齐（断线期间错过的变化也一并补上）
    const before = last
    const now = await snapshot()
    last ??= now
    const base = before ?? last
    await send('live', liveDiff(null, now)).catch(() => {})
    const box = outbox(send)
    conns.add(box)
    // 第一包在路上时，别的页面可能都断开了（比较停掉、last 清空：开满时后台的让出连接正好在这一刻），
    // 从这一份接着比；也可能已经替别的页面比过一次了，那次没给它，这中间变的补上，不然会一直停在旧的样子
    if (!last) last = now
    else if (last !== base) box.put(missed(now, last))
    timer ??= setInterval(() => void tick(), EVENTS_TICK_MS)
    timer.unref?.()
    return () => {
      conns.delete(box)
      if (!conns.size && timer) {
        clearInterval(timer)
        timer = null
        last = null
      }
    }
  }
}

type FeedEvent = [event: string, data: unknown]

/** 哪些顶层对话的 live 变了；prev 为 null 就是全部 */
function liveDiff(prev: Snapshot | null, now: Snapshot) {
  const changed: Record<string, TaskLive> = {}
  for (const [id, l] of now.lives) if (prev?.lives.get(id) !== l) changed[id] = JSON.parse(l) as TaskLive
  return changed
}

/** 页面漏掉了一次比较：live 补变了的，其余几类不细分，整类重取 */
function missed(had: Snapshot, now: Snapshot): FeedEvent[] {
  const all = (['children', 'flow-runs', 'bugs'] as const).map((what): FeedEvent => [
    'changed',
    { type: 'changed', what } satisfies ChangedSignal,
  ])
  return [['live', liveDiff(had, now)], ['tasks', { minor: false } satisfies TasksChanged], ...all]
}

interface Outbox {
  put: (events: FeedEvent[]) => void
}

/**
 * 一个页面的待发箱：上一批页面还没收下时，后来的合进同一批（live 按对话取最新的、同一类 changed 的 key 并起来），
 * 收得慢的页面不会越攒越多，也不拖住别的页面
 */
function outbox(send: Parameters<PageFeed>[0]): Outbox {
  let next = new Map<string, FeedEvent>()
  let busy = false
  async function drain() {
    busy = true
    while (next.size) {
      const batch = next
      next = new Map()
      await Promise.all([...batch.values()].map(([e, d]) => send(e, d))).catch(() => {})
    }
    busy = false
  }
  return {
    put(events) {
      for (const [event, data] of events) {
        const key = event === 'changed' ? `changed:${(data as ChangedSignal).what}` : event
        const old = next.get(key)?.[1]
        next.set(key, [event, old ? mergeEvent(event, old, data) : data])
      }
      if (!busy && next.size) void drain()
    },
  }
}

function mergeEvent(event: string, old: unknown, now: unknown) {
  if (event === 'live') return { ...(old as object), ...(now as object) }
  // 攒下的里面有一次不只是更新时间变，就得马上拉
  if (event === 'tasks') return { minor: (old as TasksChanged).minor && (now as TasksChanged).minor }
  if (event !== 'changed') return now
  const [a, b] = [old as ChangedSignal, now as ChangedSignal]
  // 有一边没限定 key 就是整类都要重取
  if (!a.keys || !b.keys) return { type: b.type, what: b.what }
  return { ...b, keys: [...new Set([...a.keys, ...b.keys])] }
}

/** 子对话栏、Bug 列表的一行：更新时间变了也算（各自另有节流） */
const listKey = (t: Task) => `${taskRowKey(t)}|${t.updatedAt}`
