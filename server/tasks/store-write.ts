import type { Task, TaskData, TaskMessage } from '../../shared/schema.ts'
import { log } from '../log.ts'
import { mergeInto, missingFrom, type Held } from './held.ts'
import type { TaskMark } from './task-mark.ts'

/**
 * 改对话记录的两个写法：
 *
 * - `edit`：只提交要改的字段，新代码都用它。改的一定是现在的那份，从取到写中间插不进别的事。
 * - `update`：整份写回，执行器落盘和以前写的代码在用。手里那份要是取出来以后等过别的事、又不是内存里的同一份，
 *   就会把等的时候别人改的（改名、置顶、说的话）盖掉。用的地方只许变少（scripts/structure-check.mjs 的 taskWrites）。
 */

/**
 * 要改的字段：没写的不动，要清掉的写 undefined（写 delete 盖不掉旧值）。
 * id、项目、建立时间改不了，写了类型就不过：整份的 `{ ...task, 字段 }` 也因此传不进来，只能写改了的那几个
 */
export type TaskPatch = Partial<Omit<TaskData, 'projectId' | 'messages'>> & {
  updatedAt?: string
  id?: never
  projectId?: never
  createdAt?: never
}

/** 看着现在的样子算出要改什么；null 是看过之后不用改，什么都不写 */
type Change = (task: Task) => (TaskPatch & { messages?: TaskMessage[] }) | null

interface WriteOpts {
  /** 保留原来的列表时间（预热收尾、归档这类不算「刚有活动」的） */
  keepUpdatedAt?: boolean
  /**
   * 对话消息立即写，不走 400ms 合并窗口：关键节点（节点开始/结束、提问、任务结束/失败/停止）用它，
   * 面板被强杀时不会丢最后一段内容；流式输出途中的中间态仍然合并写
   */
  now?: boolean
}

interface WriteCtx {
  held: Held
  /** 全部任务的列表那份：已经加载过的同步给，没加载过的先读盘 */
  loaded: () => Map<string, Task> | null
  all: () => Promise<Map<string, Task>>
  getFull: (id: string) => Promise<Task | null>
  /** 这个消息数组是列表里的摘要（只有用户说的话），不是完整对话 */
  isDigest: (messages: TaskMessage[]) => boolean
  /** 列表那份换成最新的，返回上一次和这一次写回时的要点 */
  note: (map: Map<string, Task>, old: Task, item: Task) => { old: TaskMark | null; now: TaskMark }
  persist: (task: Task, opts?: { now?: boolean }) => Promise<unknown>
  /** 只写任务本身的小文件，不碰对话文件 */
  persistMeta: (task: Task) => Promise<unknown>
  changed: (mark: { old: TaskMark | null; now: TaskMark }, next: Task) => void
}

export interface TaskWrites {
  /**
   * 只提交改动。对话不在了、回调说不用改，都返回 null。
   *
   * - 看着现在的样子改：`edit(id, (task) => ({ inbox: [...task.inbox, 一条] }))`，消息也这样加、改。
   *   回调当场跑完（写成 async 类型不过）：要等的（git、联网、读角色）先等完，把结果带进来。
   *   现成的函数直接改 task 的（setChild、settleWait 这类），调完把它改的字段返回出来：`{ child: task.child }`。
   * - 不看现在的样子、也不改消息：`edit(id, { pinned: true })`，不读也不写对话文件，返回的是列表那份。
   *
   * 正在执行的对话改的就是执行位上那份，跟着页面走的版本号由调用方自己加（`entry.rev++`）
   */
  edit(id: string, change: TaskPatch | Change, opts?: WriteOpts): Promise<Task | null>
  /**
   * 整份写回：把改动合进内存里那一份，返回的也是它。不带 messages 时只盖给了的字段。
   * 新代码用 edit，这个只留给执行器落盘和还没迁的旧代码
   */
  update(id: string, input: TaskData & { updatedAt?: string }, opts?: WriteOpts): Promise<Task | null>
}

export function createTaskWrites(x: WriteCtx): TaskWrites {
  async function update(id: string, input: TaskData & { updatedAt?: string }, opts?: WriteOpts) {
    const { held } = x
    // 放弃了的执行（见 held.ts 的 retire）又写回来：新的一轮可能已经开了，不认
    if (held.isRetired(input)) {
      log.warn('task', '已经放弃的执行又写回，忽略', { task: id })
      return held.peek(id) ?? null
    }
    const map = x.loaded() ?? (await x.all())
    // 调用方给了完整对话（执行中的落盘都是）就不用再读旧的：读过的对话只留十几个（见 held.ts），
    // 同时在跑的对话一多（父对话派出十几个子对话），每次落盘都会把别人挤出去、自己又从磁盘重读一遍对话，
    // 读文件 + 校验几 MB 的 JSON 一秒几十次，事件循环被占满，整个面板跟着卡
    const brief = Array.isArray(input.messages) && x.isDigest(input.messages)
    if (brief || !Array.isArray(input.messages)) await x.getFull(id)
    const old = map.get(id)
    if (!old) return null
    // 默认用现在的时间；预热收尾这类要保留原来的列表时间时，用调用方给的值
    const updatedAt = opts?.keepUpdatedAt ? (input.updatedAt ?? old.updatedAt) : new Date().toISOString()
    const cur = held.peek(id)
    const item = cur ?? ({ ...input } as Task)
    if (cur && brief)
      mergeInto(cur, { ...input, messages: [...cur.messages, ...missingFrom(cur.messages, input.messages)] })
    else if (cur && Array.isArray(input.messages)) mergeInto(cur, input)
    else if (cur) Object.assign(cur, input)
    const createdAt = item.createdAt ?? old.createdAt
    Object.assign(item, { id, projectId: old.projectId, createdAt, updatedAt })
    const mark = x.note(map, old, item)
    held.put(item)
    await x.persist(item, opts)
    x.changed(mark, item)
    return item
  }

  /**
   * 直接给字段：不读也不写对话文件。
   *
   * 打开对话页（`/seen`）这类请求每次都要改一个小字段：走 `update` 要么把几 MB 的对话读一遍再校验
   * （实测 2MB / 611 条要 91–133ms），要么调用方传一份不完整的 messages 进来、把对话文件覆盖掉
   */
  async function setFields(id: string, patch: TaskPatch, opts?: WriteOpts) {
    const map = await x.all()
    const old = map.get(id)
    if (!old) return null
    const updatedAt = opts?.keepUpdatedAt ? (patch.updatedAt ?? old.updatedAt) : new Date().toISOString()
    const item = { ...old, ...patch, id, projectId: old.projectId, updatedAt } as Task
    const mark = x.note(map, old, item)
    // 内存里还留着这份对话（刚读过、正在执行、别处正拿着）时一起改：不然下一次落盘或推送会把旧值带回去
    const hit = x.held.peek(id)
    if (hit) Object.assign(hit, patch, { updatedAt })
    await x.persistMeta(item)
    x.changed(mark, item)
    return item
  }

  async function edit(id: string, change: TaskPatch | Change, opts?: WriteOpts): Promise<Task | null> {
    if (typeof change !== 'function') return setFields(id, change, opts)
    // 拿到以后到 update 合并完都是同步的，别处插不进来。已经在内存里的不等，调用完当场就改好了
    const task = x.held.use(id) ?? (await x.getFull(id))
    const patch = task && change(task)
    return patch ? update(id, Object.assign(task, patch), opts) : null
  }

  return { update, edit }
}
