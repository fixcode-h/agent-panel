import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readdir, stat, unlink } from 'node:fs/promises'
import path from 'node:path'
import { Task, TaskMessage, type TaskData } from '../../shared/schema.ts'
import { messageStamp } from '../../shared/task.ts'
import { NOT_STORED_FIELDS } from '../../shared/live/task-live.ts'
import { log } from '../log.ts'
import { removeTaskLog, setTaskLogPath } from './log.ts'
import { DATA_DIR, archiveBrokenFile, onReset, readJsonDetailed, writeJsonAtomic } from '../store.ts'
import { createMessagesStates } from './messages-state.ts'
import { type MessagesFileState, sameOnDisk, stateFromRead, writeMessagesFile } from './messages-write.ts'
import { MSG_JSONL, MSG_LEGACY, readMessagesFile, statMessagesFile } from './messages-file.ts'
import { oldMessagesNotice } from './messages-old.ts'
import { createHeld, currentOf, mergeInto, missingFrom } from './held.ts'
import { taskMark, type TaskMark } from './task-mark.ts'
import { archiveBadMeta, rebuildMeta } from './rebuild-meta.ts'

/**
 * 任务按项目分目录存，每个任务两个文件：
 *
 *   tasks/projects/<项目 id>/<任务 id>.json            任务本身（节点、用量、改动…），只带用户发的消息
 *   tasks/projects/<项目 id>/<任务 id>.messages.jsonl  全部对话消息，追加写（格式见 tasks/messages-file.ts）
 *   tasks/chats/…                                      Chat 模式的聊天（不属于任何项目）
 *
 * 启动时只读第一种（小），列表、侧栏都够用；对话消息在打开任务时才读，读过的留一些在内存里。
 * 更早的存储布局（tasks.json、items/、整份重写的 .messages.json）这一版不认：启动和导入备份时按数据版本拦下（server/migrations、
 * server/backup/version.ts），万一还留着只有 .messages.json 的对话，打开时说清楚全文在哪（messages-old.ts）。
 */
export const TASKS_ROOT = path.join(DATA_DIR, 'tasks')

export const safeTaskId = (id: string) => /^[\w-]+$/.test(id)
const safeId = safeTaskId
export const taskDirOf = (projectId: string) =>
  projectId && safeId(projectId) ? path.join(TASKS_ROOT, 'projects', projectId) : path.join(TASKS_ROOT, 'chats')
const dirOf = taskDirOf
/** 一次启动里最多自动留档重建几条过不了 schema 的任务记录（见 load 里的说明） */
const BAD_META_LIMIT = 5

/** 任务文件里只放用户消息：摘要要第一条要求，清理附件要知道哪些附件还在用 */
export const head = (t: Task): Task => ({ ...t, messages: t.messages.filter((m) => m.role === 'user') })

/**
 * 写盘的那份：去掉运行时字段（shared/live/task-live.ts 的 NOT_STORED_FIELDS）和交给界面时带的 live。
 * 这些是服务端按进程、后台命令当场算的，存下来重启后就是过期的假象（旧文件里存过的由数据迁移清掉）
 */
function stored(t: Task): Task {
  const out: Record<string, unknown> = { ...t }
  for (const k of [...NOT_STORED_FIELDS, 'live']) delete out[k] // delete-ok: 写盘用的副本，不经 store.update 合并
  return out as Task
}

/** 每个任务的指纹缓存：跟上一次算的时候比，只重算变了的那几条消息 */
type StampCache = {
  ids: string[]
  /** 与 ids 对应的骨架（不含工具输出内容），用来认出中间哪条被原地改过 */
  shapes: string[]
  /** 与 ids 对应的完整指纹 */
  stamps: string[]
  /** 上次整体核对的时间 */
  verifiedAt: number
}

/**
 * 消息指纹的增量计算。
 *
 * 为什么不再每次全量算：任务越长，算一次越贵——`messageStamp` 要把每条消息的每个工具输出逐字符扫一遍，
 * 而执行中的任务每秒钟都会被问一次「消息变了没有、要不要落盘」（`server/tasks/index.ts` 的 `changed`）。
 * 一秒一次 O(全部工具输出) 的字符串扫描就是持续的抖动和高位堆，任务越长越明显。
 *
 * 现在只在这些位置重算，其余沿用上次存的指纹：
 * - 最后一条消息：流式输出一直在改它，代价有上界（只有一条）；
 * - 骨架变了的那条：并发节点会去改不是末尾的消息，骨架（文字、工具名和输出长度类字段）变了就能认出来；
 * - 到隔一段时间整体重算一次：工具输出是按快照替换的，长度可能刚好不变（边跑边刷新的状态行），
 *   骨架看不出来，靠这个兜底。漏写盘最多晚一个间隔，下次核对时会认出来并补写。
 */
export function createStampTracker(verifyMs = 10_000) {
  const cache = new Map<string, StampCache>()
  /** 测试和测量用：完整指纹、骨架各算了多少次 */
  let full = 0
  let shape = 0
  return {
    /** 消息数组的指纹（存进 written 的那份）：条数 + 每条 id 和指纹 */
    stamp(id: string, msgs: TaskMessage[]): string {
      const prev = cache.get(id)
      const now = Date.now()
      const verify = !prev || now - prev.verifiedAt >= verifyMs
      const last = msgs.length - 1
      const next: StampCache = { ids: [], shapes: [], stamps: [], verifiedAt: verify ? now : prev!.verifiedAt }
      for (let i = 0; i < msgs.length; i++) {
        const m = msgs[i]
        const skeleton = messageStamp(m, false)
        shape++
        // 末尾那条每次重算；中间的骨架没变就沿用上次的完整指纹
        const same = !verify && i !== last && prev!.ids[i] === m.id && prev!.shapes[i] === skeleton
        let stamp: string
        if (same) stamp = prev!.stamps[i]
        else {
          stamp = messageStamp(m)
          full++
        }
        next.ids.push(m.id)
        next.shapes.push(skeleton)
        next.stamps.push(stamp)
      }
      cache.set(id, next)
      return `${msgs.length}:${next.ids.map((x, i) => x + next.stamps[i]).join(';')}`
    },
    /** 上一次 stamp 算出的逐条 id 和指纹：决定追加哪几行（拿到的是缓存本身，不要改它） */
    detail(id: string): { ids: string[]; stamps: string[] } | undefined {
      return cache.get(id)
    },
    forget(id: string) {
      cache.delete(id)
    },
    clear() {
      cache.clear()
    },
    stats() {
      return { full, shape }
    },
  }
}

/**
 * 消息文件的最小写入间隔。流式输出时一秒会更新几十次，每次都把几 MB 的对话重新算一遍指纹、
 * 序列化、写一遍盘，磁盘和事件循环都被占满（推送跟着变慢、延迟，前端还会收到积压后一起重渲染）。
 * 窗口内只留最后一次，到点写最新的；任务本身的小文件（不带对话）照旧每次写，崩溃最多丢窗口内这点对话。
 */
const MSG_GAP = 400
/** 写一次越慢、窗口越宽：写盘时间最多占窗口的五分之一，长对话流式输出时不至于一直在序列化几 MB 的 JSON */
const MSG_GAP_FACTOR = 5
/** 窗口最宽这么久：被强杀时最多丢这么久的流式输出；关键节点（结束、提问、停止）照旧立即写 */
const MSG_GAP_MAX = 2000
/** 写一次对话文件超过这么久就记一笔日志：分得清「面板卡」是不是卡在写盘上 */
const SLOW_WRITE_MS = 300

/** 下一次合并写至少隔多久：按这个对话上一次写盘实际花的时间放宽 */
export function messageGap(lastWriteMs: number) {
  return Math.min(MSG_GAP_MAX, Math.max(MSG_GAP, Math.round(lastWriteMs * MSG_GAP_FACTOR)))
}

/**
 * 任务每次落盘的监听（ADR 0049 第三期：面板事件 task.* 的钩子从这里比出来，见 server/hooks/notify.ts）。
 * old、now 是上一次和这一次写回时记下的要点（见 task-mark.ts），不是前后两个对象：内存里只有一份，
 * 旧对象已经是新的样子；next 是现在的样子，等写盘的时候可能又变了，比前后只看 old、now。
 * 只给不改数据的旁观者用：回调同步调用、不等它，回调里出错也不影响落盘
 */
type TaskChange = (old: TaskMark | null, now: TaskMark, next: Task) => void
const changeListeners = new Set<TaskChange>() // 模块状态：会话，跟着进程或连接一起没
export function onTaskChange(cb: TaskChange) {
  changeListeners.add(cb)
  return () => changeListeners.delete(cb)
}
function changed(m: { old: TaskMark | null; now: TaskMark }, next: Task) {
  for (const cb of changeListeners)
    try {
      cb(m.old, m.now, next)
    } catch {
      // 回调自己出的错不该影响调用方
    }
}

/**
 * 任务记录：任务本身全部读进内存，对话消息按需读。写入按任务串行化、原子写；消息没变时只重写小的任务文件。
 *
 * 同一个对话读进内存后始终是同一份对象（见 held.ts）：get、update 给的、执行位上拿着的都是它，写回是把改动合进去，不换对象。
 * 所以手里那份隔了多久都是最新的，写回去不会盖掉别人的改动；反过来，不能拿它当「改之前的样子」，要比较先自己记下来
 */
export function createTaskStore() {
  let metas: Map<string, Task> | null = null
  let loading: Promise<Map<string, Task>> | null = null
  /** 已经读了对话的任务，每个对话只有一份 */
  const held = createHeld({ evicted: (id) => disk.evicted(id) })
  /**
   * 列表里那份任务的消息数组：只有用户说的话（见 head）。按数组认，展开成新对象也认得出。
   * 有人拿它整份写回时不能当成完整对话，不然 Agent 说的话全没了
   */
  const digests = new WeakSet<TaskMessage[]>()
  /** 上一次写回（或刚读进来）时的要点，给 changed 比前后用 */
  const marks = new Map<string, TaskMark>()
  /** 消息指纹的增量缓存，按任务一份 */
  const stamps = createStampTracker()
  const writing = new Map<string, Promise<void>>()
  /** 合并窗口内等着写的最新一份和定时器 */
  const msgPending = new Map<string, Task>()
  const msgTimers = new Map<string, ReturnType<typeof setTimeout>>()
  /**
   * 每个对话的对话文件现在在盘上是什么样：没变就不写、变了决定追加哪几行、什么时候压实。
   * 不知道（刚启动没读过、很久没写过、读到坏行）时下一次整份重写，不往后追加
   */
  const disk = createMessagesStates({ stamps, busy: (id) => held.keeps(id) || msgTimers.has(id) })
  /**
   * 父对话 → 子对话 id 的索引：找子对话不再每次把全部对话过一遍（每轮结束、停止、合并都要找）。
   * 只存 id、取的时候从 metas 拿最新的那份；父子关系变了（新建、删除、改了 parentTaskId）就整份作废，下次用到时重建
   */
  let kidsIndex: { src: Map<string, Task>; map: Map<string, Set<string>> } | null = null
  const dropKidsIndex = () => (kidsIndex = null)
  onReset(() => {
    dropKidsIndex()
    metas = null
    loading = null
    held.clear()
    marks.clear()
    disk.clear()
    for (const timer of msgTimers.values()) clearTimeout(timer)
    msgTimers.clear()
    msgPending.clear()
  })

  const fileOf = (t: { id: string; projectId: string }) => path.join(dirOf(t.projectId), `${t.id}.json`)
  /** 对话文件去掉后缀的路径：JSONL 和旧格式共用（见 tasks/messages-file.ts） */
  const msgBaseOf = (t: { id: string; projectId: string }) => path.join(dirOf(t.projectId), t.id)
  const msgFileOf = (t: { id: string; projectId: string }) => msgBaseOf(t) + MSG_JSONL
  // 对话专属日志和对话文件放在一起（见 task-log.ts）：按 id 找它属于哪个项目目录，内存里没有的不写
  const logFileOf = (t: { id: string; projectId: string }) => path.join(dirOf(t.projectId), `${t.id}.log`)
  setTaskLogPath((id) => {
    const t = held.peek(id) ?? metas?.get(id)
    return t ? logFileOf(t) : undefined
  })

  /** 列表里那份：记下它的消息数组只是摘要 */
  function digest(t: Task): Task {
    digests.add(t.messages)
    return t
  }

  async function writeFull(t: Task) {
    await writeJsonAtomic(fileOf(t), stored(head(t)))
  }

  /**
   * 写对话消息：指纹没变就跳过（增量算，不每次扫全部工具输出）。
   * 盘上的是这次的前缀（只多了消息、或有几条原地改过）就只追加变了的那几行；
   * 删过、换过顺序（返工、回退）或者覆盖记录攒多了，就整份原子重写（压实）。
   */
  async function writeMessages(t: Task, atKey = false) {
    // 先核对盘上还是上次写完的样子（没被外面改过、删掉），再算指纹：指纹和要写的内容得在同一刻取，
    // 中间不能隔着 await，执行中的对话随时在改
    const known = disk.get(t.id)
    const prev = known && (await sameOnDisk(msgBaseOf(t), known)) ? known : undefined
    const key = stamps.stamp(t.id, t.messages)
    if (prev?.key === key) return
    const began = performance.now()
    let next: MessagesFileState
    try {
      next = await writeMessagesFile({
        base: msgBaseOf(t),
        msgs: t.messages,
        key,
        cur: stamps.detail(t.id)!,
        prev,
        atKey,
      })
    } catch (e) {
      if ((e as { appendFailed?: boolean }).appendFailed) disk.know(t.id, undefined)
      throw e
    }
    const spent = performance.now() - began
    if (spent >= SLOW_WRITE_MS)
      log.warn('task', '写对话文件慢', { task: t.id, ms: Math.round(spent), messages: t.messages.length })
    // 写成功才记状态：写失败（磁盘满、杀毒软件占着文件）时下一次还要重试，不然这段对话就再也不落盘了。
    // 窗口按「真的写了盘」的时间算：窗口里合并写的那一次也要算，不然下一次会提前破窗口
    disk.wrote(t.id, next, spent)
  }

  /** 同任务的写入排队，前一次失败不影响后面的 */
  function queueWrite(t: Task, run: (x: Task) => Promise<void>) {
    const id = t.id
    const next = (writing.get(id) ?? Promise.resolve()).catch(() => {}).then(() => run(t))
    writing.set(id, next)
    void next.finally(() => writing.get(id) === next && writing.delete(id)).catch(() => {})
    return next
  }

  /**
   * 写对话消息文件：不在窗口内就写，窗口内只留最后一次，到点写最新的一份。
   * window 为 false（关键节点、任务结束/失败/停止）时立即写，窗口里排着的那份作废：写的就是最新内容
   */
  function persistMessages(t: Task, window = true): Promise<void> | undefined {
    const id = t.id
    const last = disk.lastWrite(id)
    const wait = (last?.at ?? 0) + messageGap(last?.ms ?? 0) - Date.now()
    if (window && wait > 0) {
      msgPending.set(id, t)
      if (!msgTimers.has(id)) {
        msgTimers.set(
          id,
          setTimeout(() => {
            msgTimers.delete(id)
            const last = msgPending.get(id)
            msgPending.delete(id)
            if (last) void queueWrite(last, (x) => writeMessages(x))
          }, wait),
        )
      }
      return undefined
    }
    // 立即写：排着的定时器和那份旧内容一起收掉，不做到点又把旧内容写回来
    const timer = msgTimers.get(id)
    if (timer) clearTimeout(timer)
    msgTimers.delete(id)
    msgPending.delete(id)
    return queueWrite(t, (x) => writeMessages(x, true))
  }

  /**
   * 读任务记录。旧版本格式的转换（没有 turnSeenAt、旧的运行时字段）在 server/migrations 里一次做完，这里只管当前格式
   */
  function parseTask(raw: unknown): Task | undefined {
    const p = Task.safeParse(raw)
    if (!p.success) return undefined
    const t = p.data
    // 「在排队等名额」是内存里的临时状态（此刻真的在排队才该有），进程重启后不可能还在排。
    // 让出名额 / 保活等下一句时可能漏清它，快照里就带着一条陈旧标记（页面上显示成在排队）；
    // 这里丢掉，免得重启后凭空显示排队。以后每轮跑起来写回快照时再按当时情况重新写。
    // 这不是旧格式迁移：任何版本重启后都可能遇到，所以每次读都要做
    delete t.apiWait
    for (const s of t.steps) delete s.apiWait
    return t
  }

  async function load() {
    const map = new Map<string, Task>()
    const dirs: { dir: string; projectId: string }[] = [{ dir: path.join(TASKS_ROOT, 'chats'), projectId: '' }]
    const projectsDir = path.join(TASKS_ROOT, 'projects')
    if (existsSync(projectsDir))
      for (const d of await readdir(projectsDir, { withFileTypes: true }))
        if (d.isDirectory()) dirs.push({ dir: path.join(projectsDir, d.name), projectId: d.name })
    const rebuilt: string[] = []
    /** 任务记录过不了 schema、没能留档的 id：原文件还在原位，重建时不能覆盖它 */
    const kept = new Set<string>()
    /**
     * 这次启动里过不了 schema 的记录数：超过上限就不再留档重建，原文件原地保留。
     * 一下子坏很多通常是升级后某个迁移漏了字段，不是文件真坏了；全部重建成最小记录会把
     * 父子关系、独立分支、计划步骤批量丢掉，宁可先停下来让用户看到日志、等修复版本
     */
    let invalid = 0
    for (const { dir, projectId } of dirs) {
      if (!existsSync(dir)) continue
      const names = await readdir(dir)
      for (const f of names) {
        if (!f.endsWith('.json') || f.endsWith(MSG_LEGACY)) continue
        const file = path.join(dir, f)
        const raw = await readJsonDetailed(file)
        // 坏了的那份已经被 readJsonDetailed 挪进留档目录并打了日志：这里当「这个任务的记录读不出来」处理，
        // 下面会用同目录的对话文件把它重建回来，不能让整个对话从列表里消失
        const task = raw.state === 'ok' ? parseTask(raw.value) : undefined
        if (task) map.set(task.id, task)
        else if (raw.state === 'ok') {
          invalid++
          if (invalid > BAD_META_LIMIT || !(await archiveBadMeta(file, f))) kept.add(f.slice(0, -'.json'.length))
        }
      }
      // 只有对话文件、没有（或丢了、坏了）任务记录：从对话反推一个最小的任务记录，
      // 让这个对话重新出现在列表里、内容能打开。同一个 load 里做，不另起一次扫描
      const seen = new Set<string>()
      for (const f of names) {
        if (!f.endsWith(MSG_JSONL)) {
          // 任务记录也没有、只剩旧格式对话文件：读不了就重建不出来，日志里说一声文件在哪（文件原地不动）
          const old = f.endsWith(MSG_LEGACY) ? f.slice(0, -MSG_LEGACY.length) : ''
          if (old && !map.has(old) && !names.includes(old + MSG_JSONL))
            console.error(`任务 ${old} 的任务记录没有了，只剩旧格式的对话文件，这个版本读不了：${path.join(dir, f)}`)
          continue
        }
        const id = f.slice(0, -MSG_JSONL.length)
        if (map.has(id) || seen.has(id)) continue
        seen.add(id)
        if (!safeId(id)) {
          console.error(`任务对话文件名不是合法 id，已跳过：${f}`)
          continue
        }
        if (await rebuildMeta(dir, projectId, id, map, kept.has(id))) rebuilt.push(id)
      }
    }
    if (rebuilt.length) console.error(`这些对话的任务记录丢失，已从对话内容重建：${rebuilt.join('、')}`)
    if (invalid > BAD_META_LIMIT)
      console.error(
        `有 ${invalid} 条任务记录这个版本读不懂，超过 ${BAD_META_LIMIT} 条，只留档重建了前 ${BAD_META_LIMIT} 条，其余原文件原地保留没动。` +
          '多半是升级后的数据迁移有问题：请先别手动改这些文件，升级到修复版本后会重新读到',
      )
    return map
  }

  async function all() {
    if (metas) return metas
    loading ??= load().then(
      (m) => {
        for (const t of m.values()) digest(t)
        return (metas = m)
      },
      (err) => {
        // 一次瞬时读错误（文件被杀软占着之类）不能变成永久故障：清掉 loading，下一次请求重新读
        loading = null
        throw err
      },
    )
    return loading
  }

  /** 完整任务（带全部消息）；读过的放进内存，超出数量时丢掉最久没用的 */
  async function getFull(id: string): Promise<Task | null> {
    const hit = held.use(id)
    if (hit) return hit
    const map = await all()
    const before = map.get(id)
    if (!before) return null
    const r = await readMessagesFile(msgBaseOf(before)).catch((e) => {
      log.warn('task', '对话文件读不出来', { task: id, error: String(e) })
      return null
    })
    // 坏了的对话文件先留档：之后的整份重写会把它盖掉
    if (r?.state === 'broken') {
      const b = await archiveBrokenFile(msgFileOf(before), r.reason, r.bytes)
      log.warn('task', '对话文件损坏，按任务文件里的用户消息打开', { task: id, backup: b.archived ? b.backup : '' })
    }
    // 读盘的时候别处可能也读好了一份（用它，不能出现两份），或者改过字段、把它删了（按现在的来）
    const raced = held.use(id)
    if (raced) return raced
    const meta = map.get(id)
    if (!meta) return null
    // 消息文件丢了或坏了：至少还有用户发的那些（复制一份，列表那份的数组不能拿来往里加）
    const ok = r?.state === 'ok'
    const task = { ...meta, messages: ok ? r.messages : [...meta.messages] }
    if (r?.state === 'old') task.messages.push(oldMessagesNotice(meta, r.file))
    // 按读到的内容重新算指纹，不沿用写的时候留的缓存：盘上的可能和当时不一样了。
    // 读不出来、文件没了：不知道盘上什么样，下一次整份重写
    stamps.forget(id)
    disk.know(
      id,
      ok ? stateFromRead(stamps.stamp(id, task.messages), stamps.detail(id)!, task.messages.length, r) : undefined,
    )
    held.put(task)
    if (!marks.has(id)) marks.set(id, taskMark(task))
    return task
  }

  /** 列表那份换成最新的，返回上一次和这一次写回时的要点 */
  function note(map: Map<string, Task>, old: Task, item: Task) {
    const mark = { old: marks.get(item.id) ?? taskMark(old), now: taskMark(item) }
    marks.set(item.id, mark.now)
    map.set(item.id, digest(head(item)))
    if (item.parentTaskId !== old.parentTaskId) dropKidsIndex()
    return mark
  }

  function persist(task: Task, opts?: { now?: boolean }) {
    const next = queueWrite(task, writeFull)
    // 对话文件单独节流：任务本身的小文件每次都写，状态和列表不会落后
    const msgs = persistMessages(task, !opts?.now)
    return msgs ? Promise.all([next, msgs]).then(() => {}) : next
  }

  /** 每个对话的两个文件在磁盘上占多少（数据页按项目、父子对话列占用用） */
  async function diskSizes() {
    const out: { id: string; bytes: number }[] = []
    for (const meta of (await all()).values()) {
      let bytes = 0
      bytes += await stat(fileOf(meta)).then(
        (x) => x.size,
        () => 0,
      )
      bytes += (await statMessagesFile(msgBaseOf(meta)))?.size ?? 0
      out.push({ id: meta.id, bytes })
    }
    return out
  }

  /**
   * 把 400ms 合并窗口里还没写的对话消息立即写掉，并等所有排着的写入结束。
   * 退出前调用：不然 process.exit 会丢掉最后不到一秒的输出（往往正是 Agent 的最后一段回复）
   */
  async function flushAll() {
    for (const [id, timer] of msgTimers) {
      clearTimeout(timer)
      msgTimers.delete(id)
      const last = msgPending.get(id)
      msgPending.delete(id)
      if (last) void queueWrite(last, (x) => writeMessages(x))
    }
    // 写失败照样要让调用方知道：逐个收集，不吞掉
    const res = await Promise.allSettled([...writing.values()])
    const bad = res.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
    if (bad.length) throw new Error(bad.map((r) => String((r.reason as Error)?.message ?? r.reason)).join('; '))
  }

  return {
    diskSizes,
    flushAll,
    /** 所有任务，只带用户发的消息（列表、摘要、附件清理用）；要完整对话用 get */
    async list(): Promise<Task[]> {
      return [...(await all()).values()]
    },
    get: getFull,
    /**
     * 直接挂在这个对话下面的子对话（和 list 一样只带用户消息，含进了回收站的）：
     * 等价于 `(await list()).filter((x) => x.parentTaskId === id)`，但走索引，不扫全部对话
     */
    async childrenOf(parentId: string): Promise<Task[]> {
      const map = await all()
      if (!kidsIndex || kidsIndex.src !== map) {
        const idx = new Map<string, Set<string>>()
        for (const t of map.values())
          if (t.parentTaskId) {
            let set = idx.get(t.parentTaskId)
            if (!set) idx.set(t.parentTaskId, (set = new Set()))
            set.add(t.id)
          }
        kidsIndex = { src: map, map: idx }
      }
      const out: Task[] = []
      for (const id of kidsIndex.map.get(parentId) ?? []) {
        const t = map.get(id)
        if (t) out.push(t)
      }
      return out
    },
    /**
     * 只读对话消息，不进 full 缓存：对话搜索一次要扫几十个对话，
     * 走 get 会把用户正在看的那份挤出缓存（下次打开又要重读几 MB）
     */
    /**
     * 消息文件现在的指纹（mtime + 大小）：调用方按它判断要不要重读。
     * 搜索缓存不能用任务的 updatedAt 当 key——消息文件有 400ms 合并写窗口，任务文件先更新，
     * 按 updatedAt 缓存会把「少一条消息」的盘面留到这些消息真的落盘之后
     */
    async messagesStamp(id: string): Promise<string> {
      const meta = (await all()).get(id)
      if (!meta) return ''
      const st = await statMessagesFile(msgBaseOf(meta))
      return st ? `${st.mtimeMs}:${st.size}` : ''
    },
    async readMessages(id: string): Promise<TaskMessage[] | null> {
      const meta = (await all()).get(id)
      if (!meta) return null
      const r = await readMessagesFile(msgBaseOf(meta)).catch(() => null)
      return r?.state === 'ok' ? r.messages : null
    },
    /**
     * 任务本身（用量、节点、状态、标题…），不读对话文件：
     * 返回的 messages 只有任务文件里的那几条用户消息。
     * 每秒都在刷的用量统计用它——用 getFull 会把整棵树每个任务的对话都读进内存，还会把打开过的任务挤出 full 缓存
     */
    async getMeta(id: string): Promise<Task | null> {
      return held.peek(id) ?? (await all()).get(id) ?? null
    },
    async create(input: TaskData & { id?: string }) {
      const now = new Date().toISOString()
      // 复制一份：分叉、派子对话时传进来的草稿里，会话、计划这些还是原对话的对象，不复制的话新对话一跑就改到原来那个
      const item = structuredClone({ ...input, id: input.id ?? randomUUID(), createdAt: now, updatedAt: now }) as Task
      ;(await all()).set(item.id, digest(head(item)))
      if (item.parentTaskId) dropKidsIndex()
      held.put(item)
      marks.set(item.id, taskMark(item))
      await persist(item)
      return item
    },
    /** 只要任务本身（不带对话）：实时推送判断有没有变化时用，不为一个没变的任务去读几 MB 的对话文件 */
    async peek(id: string): Promise<Task | null> {
      return (await all()).get(id) ?? null
    },
    /**
     * 已经在内存里的任务（正在跑的、读过的、启动时加载过摘要的）：同步拿，不读盘。
     * 只给必须同步判断的路径用（转交子任务前确认父对话在不在，见 ADR 0019）；拿到的是内存副本，不要改它
     */
    known(id: string): Task | null {
      return held.peek(id) ?? metas?.get(id) ?? null
    },
    /**
     * 开始执行时拿这个对话在内存里的那一份（同步）：执行位和存储用同一个对象，这一轮改的和别处改的不会互相盖。
     * 传进来的是一份拷贝时（盘上残留「执行中」被纠正过的）把它合进去，以调用方看到的为准；
     * 是被放弃的那一轮的（取出来之后才放弃）就换成现在的那份，不能把作废的旧内容合回来
     */
    own(input: Task): Task {
      const task = currentOf(input)
      const cur = held.use(task.id)
      if (cur) mergeInto(cur, digests.has(task.messages) ? { ...task, messages: cur.messages } : task)
      // 已经删掉的不放回来，不然删了的又读得出来
      else if (!metas || metas.has(task.id)) held.put(task)
      return cur ?? task
    },
    /** 放弃卡住的执行：内存里换成一份拷贝，那一轮手里的对象之后怎么改、怎么写回都不再算数（见 held.ts 的 retire） */
    detach: (task: Task): Task => held.retire(task),
    /**
     * 写回：把改动合进内存里那一份，返回的也是它。
     * keepUpdatedAt：保留原来的列表时间（预热收尾这类）。
     * now：对话消息立即写，不走 400ms 合并窗口——关键节点（节点开始/结束、提问、任务结束/失败/停止）
     * 用它，面板被强杀时不会丢最后一段内容；流式输出途中的中间态仍然合并写
     */
    async update(
      id: string,
      input: TaskData & { updatedAt?: string },
      opts?: { keepUpdatedAt?: boolean; now?: boolean },
    ) {
      // 放弃了的执行（见 held.ts 的 retire）又写回来：新的一轮可能已经开了，不认
      if (held.isRetired(input)) {
        log.warn('task', '已经放弃的执行又写回，忽略', { task: id })
        return held.peek(id) ?? null
      }
      const map = metas ?? (await all())
      // 调用方给了完整对话（执行中的落盘都是）就不用再读旧的：读过的对话只留十几个（见 held.ts），
      // 同时在跑的对话一多（父对话派出十几个子对话），每次落盘都会把别人挤出去、自己又从磁盘重读一遍对话，
      // 读文件 + 校验几 MB 的 JSON 一秒几十次，事件循环被占满，整个面板跟着卡
      const brief = Array.isArray(input.messages) && digests.has(input.messages)
      if (brief || !Array.isArray(input.messages)) await getFull(id)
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
      const mark = note(map, old, item)
      held.put(item)
      await persist(item, opts)
      changed(mark, item)
      return item
    },
    /**
     * 只改任务本身的几个字段，不读也不写对话文件。
     *
     * 打开对话页（`/seen`）这类请求每次都要改一个小字段：走 `update` 要么把几 MB 的对话读一遍再校验
     * （实测 2MB / 611 条要 91–133ms），要么调用方传一份不完整的 messages 进来、把对话文件覆盖掉。
     * patch 里不允许带 messages：对话只能经 `update` / 执行器落盘那条路写。
     */
    async updateMeta(
      id: string,
      patch: Partial<Omit<TaskData, 'messages'>> & { updatedAt?: string },
      opts?: { keepUpdatedAt?: boolean },
    ) {
      const map = await all()
      const old = map.get(id)
      if (!old) return null
      const updatedAt = opts?.keepUpdatedAt ? (patch.updatedAt ?? old.updatedAt) : new Date().toISOString()
      const item = { ...old, ...patch, id, projectId: old.projectId, updatedAt } as Task
      const mark = note(map, old, item)
      // 内存里还留着这份对话（刚读过、正在执行、别处正拿着）时一起改：不然下一次落盘或推送会把旧值带回去
      const hit = held.peek(id)
      if (hit) Object.assign(hit, patch, { updatedAt })
      await queueWrite(item, writeFull)
      changed(mark, item)
      return item
    },
    async remove(id: string) {
      const map = await all()
      const meta = map.get(id)
      if (!meta) return false
      map.delete(id)
      dropKidsIndex()
      held.forget(id)
      marks.delete(id)
      // 窗口里还等着写的那份一起丢掉，不能删完又被定时器写回来
      const timer = msgTimers.get(id)
      if (timer) clearTimeout(timer)
      msgTimers.delete(id)
      msgPending.delete(id)
      await (writing.get(id) ?? Promise.resolve()).catch(() => {})
      // 等正在写的那次写完再忘：它写完会记一笔，先忘的话又留下了
      disk.forget(id)
      await unlink(fileOf(meta)).catch(() => {})
      await unlink(msgFileOf(meta)).catch(() => {})
      await unlink(msgBaseOf(meta) + MSG_LEGACY).catch(() => {})
      removeTaskLog(logFileOf(meta))
      return true
    },
  }
}
