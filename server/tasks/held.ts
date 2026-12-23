import type { Task, TaskMessage } from '../../shared/schema.ts'
import { messageChars } from '../../shared/tasks/search.ts'

/**
 * 读进内存的完整对话：同一个对话始终只有一份。
 *
 * 面板里几十处代码都是「取出来、等 git / 联网 / 停进程、改几个字段、整份写回」。同一个对话要是有两份，
 * 拿着旧那份的一处写回时就把中间别人写的盖掉（改名、置顶、子对话的回报、刚开的独立分支）。只有一份时，
 * 等的时候别人的改动直接落在手里这一份上，写回去不会少东西。
 *
 * - 最近用过的若干份一直留着（强引用），省得反复从盘上读几 MB；
 * - 被挤出去的留一个弱引用：还有人拿着它（执行位、正等着 git 的接口、等着落盘的合并窗口）就接着给同一份，
 *   没人拿着了才真的放掉，下次从盘上读。
 */

/** 读过对话的任务最多留这么多个在内存里（正在执行的另外由执行器拿着） */
const KEEP_FULL = 12
/**
 * 留在内存里的对话合计最多这么多字符（正文、思考、工具的输入输出）。只按个数限的话，
 * 十几个带大段工具输出的长对话（每个几百万字符）能占上百 MB，打开过一遍就一直挂着；
 * 超了先丢最久没用的，最近用的两个总是留着（刚打开的那个马上还要用）。中文字符在内存里两个字节，约 32 MB
 */
const KEEP_CHARS = 16_000_000
const KEEP_MIN = 2

/** 作废的那一份 → 换上来的那一份（见 retire） */
const successors = new WeakMap<object, Task>() // 模块状态：跟着作废的那份一起回收

/**
 * 手里这份要是已经作废了（那一轮被面板放弃，见 retire），给换上来的那一份；没作废就是它自己。
 * 别处可能在放弃之前就取出了这个对话、正等着别的事：接着写作废的那份会被忽略，要写的就丢了
 */
export function currentOf(task: Task): Task {
  let now = task
  for (let next = successors.get(now); next; next = successors.get(now)) now = next
  return now
}

export type Held = ReturnType<typeof createHeld>

export function createHeld(o: { evicted: (id: string) => void }) {
  /** 最近用过的在后面 */
  const full = new Map<string, Task>()
  /** full 里每个任务的对话字符数（messageChars）和合计 */
  const sizes = new Map<string, number>()
  let chars = 0
  const refs = new Map<string, WeakRef<Task>>()
  /** 没人拿着的那份被回收后，把它的弱引用也清掉，不然开过的对话越多这张表越长 */
  const gone = new FinalizationRegistry<string>((id) => {
    if (!refs.get(id)?.deref()) refs.delete(id)
  })
  function drop(id: string) {
    full.delete(id)
    chars -= sizes.get(id) ?? 0
    sizes.delete(id)
  }

  /** 记成这个对话在内存里的那一份，超出数量时放掉最久没用的 */
  function put(task: Task) {
    drop(task.id)
    if (refs.get(task.id)?.deref() !== task) {
      refs.set(task.id, new WeakRef(task))
      gone.register(task, task.id)
    }
    full.set(task.id, task)
    const n = messageChars(task.messages)
    sizes.set(task.id, n)
    chars += n
    while (full.size > KEEP_FULL || (chars > KEEP_CHARS && full.size > KEEP_MIN)) {
      const old = full.keys().next().value!
      drop(old)
      o.evicted(old)
    }
  }

  /** 内存里有就给那一份，不影响谁先被挤出去 */
  const peek = (id: string) => full.get(id) ?? refs.get(id)?.deref()

  return {
    put,
    peek,
    /** 要用它了：挪到最后，被挤出去但还有人拿着的重新留住 */
    use(id: string): Task | undefined {
      const hit = full.get(id)
      if (hit) {
        full.delete(id)
        full.set(id, hit)
        return hit
      }
      const task = refs.get(id)?.deref()
      if (task) put(task)
      return task
    },
    /** 在不在常驻的那几份里（弱引用不算） */
    keeps: (id: string) => full.has(id),
    forget(id: string) {
      drop(id)
      refs.delete(id)
    },
    clear() {
      full.clear()
      sizes.clear()
      chars = 0
      refs.clear()
    },
    /**
     * 换成一份拷贝，原来那份从此不算数。只给「放弃卡住的执行」用（keepalive.ts 的 abandonLive）：
     * 那一轮的引擎可能过一会儿才回过神来接着改手里的对象，新的一轮不能跟着变。
     * 对话已经删掉了（内存里没有它）就不放回来，不然删了的又读得出来
     */
    retire(task: Task): Task {
      const next = structuredClone(task)
      successors.set(task, next)
      if (peek(task.id)) put(next)
      return next
    },
    isRetired: (task: object) => successors.has(task),
  }
}

/**
 * 把一份完整的任务合进内存里那一份，不换对象。
 * 整份写回：传进来的没有的键就是清掉了，内存里那份也去掉，不能留着旧值
 */
export function mergeInto(cur: Task, input: object) {
  if (cur === input) return
  const at = cur as unknown as Record<string, unknown>
  for (const k of Object.keys(at)) if (!(k in input)) delete at[k]
  Object.assign(at, input)
}

/** 摘要里的消息（只有用户说的话）和完整对话：手里没有的那几条是摘要上新加的 */
export const missingFrom = (full: TaskMessage[], digest: TaskMessage[]) => {
  const ids = new Set(full.map((m) => m.id))
  return digest.filter((m) => !ids.has(m.id))
}
