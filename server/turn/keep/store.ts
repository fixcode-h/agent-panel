/**
 * 每轮改动的留底存在哪（ADR 0112）：没有 git 快照的项目（P4、SVN、没有版本管理）里，Agent 每次改文件前后的内容按原始字节存一份。
 *
 *   <数据目录>/tasks/files/<对话 id>/turn-files/
 *     blobs/<前两位>/<sha256>.gz   内容，一样的只存一份
 *     open.json                    还没收的这一轮（改一次写一次：面板中途退出也不丢）
 *     spans/<段 id>.json           收好的一轮：哪些文件、改之前改之后各是哪份内容
 *     marks/<时间>.json            评审开始的那一刻，这个对话改过的文件各是哪份内容（./since.ts）
 *
 * 不放用户的项目里。对话彻底删掉时跟着对话目录一起删；归档的、很久没动的由 sweepKept 清（server/index.ts 每小时一次）
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { gunzip, gzip } from 'node:zlib'
import { z } from 'zod'
import { log } from '../../log.ts'
import type { Task } from '../../../shared/schema.ts'
import { TASK_FILES_DIR } from '../../store.ts'
import { taskMap } from '../../runtime/task-state.ts'
import { KeepWhy } from '../../../shared/turn/unkept.ts'

/** 超过这么大的不留底：日志、导出的大表。源码、配置远到不了 */
export const FILE_MAX = 2 * 1024 * 1024
/** 一个对话的留底压缩后最多占这么多；到了之后再改的文件标「没有留底」，已经留的不动 */
export const TASK_MAX = 64 * 1024 * 1024
/** 对话这么久没动就清掉它的留底（git 项目的快照没有引用指着，git 自己大约两周后回收） */
export const KEEP_DAYS = 30
export const ARCHIVED_DAYS = 1
const DAY = 86_400_000

const zip = promisify(gzip)
const unzip = promisify(gunzip)

/** 一个文件某一刻的样子：留了底的内容、当时没有这个文件，或者没留底（为什么、当时多大、什么时候改的） */
export const Snap = z.union([
  z.object({ h: z.string().regex(/^[0-9a-f]{64}$/), mode: z.number().optional() }),
  z.object({ gone: z.literal(true) }),
  z.object({ why: KeepWhy, size: z.number(), mtime: z.number() }),
])
export type Snap = z.infer<typeof Snap>

/** 连着的几次改动合成一步；中间别的对话动过、评审取过标记（ledger.ts 的 markKept）才另起一步。at 在一个对话里不重复、只增 */
export const Step = z.object({
  at: z.string(),
  from: Snap,
  to: Snap,
  /** 和上一步之间的空档是别的对话改的：算「评审之后又改了什么」时不能算到这个对话头上 */
  other: z.literal(true).optional(),
  /** 命令新建的（改之前确实没有，所以两头都有内容）：不是用编辑工具写的 */
  cmd: z.literal(true).optional(),
  /** 用面板撤掉了（./undo.ts 撤完时记）：不再算这个对话的改动，之后别的对话又改了这个文件也分得清 */
  undone: z.literal(true).optional(),
})
export type Step = z.infer<typeof Step>

/**
 * 这个对话第一次碰它之前在 P4 里是什么样（撤销时照着还原）：edit 是面板给它签出的，add 是面板把它加进去的，
 * open 是之前就打开着的。不知道的不写
 */
export const P4Was = z.enum(['edit', 'add', 'open'])
export type P4Was = z.infer<typeof P4Was>

export const KeptFile = z.object({
  steps: z.array(Step),
  p4: P4Was.optional(),
  /**
   * 面板登记它的删除、改名之前，它打开在哪个编号的变更列表里（default 不写）。只在本地加过、还没提交的文件删掉时只能取消打开，
   * P4 那边什么都不剩，撤销要照着加回原来那个
   */
  cl: z.string().optional(),
})
export type KeptFile = z.infer<typeof KeptFile>

export const Manifest = z.object({
  v: z.literal(1),
  id: z.string(),
  dir: z.string(),
  at: z.string(),
  end: z.string().optional(),
  /** 键是相对 dir 的路径，正斜杠 */
  files: z.record(z.string(), KeptFile),
  /** 到这个时间为止跑过的命令改了什么没查全（面板中途重启、P4 忽然连不上）：在它之前的标记，之后又改了什么说不清 */
  unsure: z.string().optional(),
})
export type Manifest = z.infer<typeof Manifest>
/**
 * 还没收的这一轮：open 是这一轮还在跑（重启后接着记），没开着的是两轮之间节点、子任务改的，等接着做的那一轮来收。
 * ran：跑过会改东西的命令、改了什么还没查（查完就去掉）。跑过哪些只在内存里，重启后看到它就知道漏了一段
 */
export const OpenManifest = Manifest.extend({ open: z.boolean(), ran: z.string().optional() })
export type OpenManifest = z.infer<typeof OpenManifest>

/** 派评审时记的标记：那一刻这个对话改过的文件各是什么样 */
export const MarkManifest = z.object({
  v: z.literal(1),
  at: z.string(),
  dir: z.string(),
  /** 当时归哪种版本管理：后来换了就接不上 */
  vcs: z.string(),
  files: z.record(z.string(), Snap),
})
export type MarkManifest = z.infer<typeof MarkManifest>

/** 对话 id 从改动记录里读出来（可能是导入的、改过的数据）：不是普通的名字就不去碰磁盘 */
const safe = (id: string) => /^[\w-]+$/.test(id)
export function keepDir(taskId: string) {
  if (!safe(taskId)) throw new Error(`对话 id 不对：${taskId}`)
  return path.join(TASK_FILES_DIR, taskId, 'turn-files')
}
const blobFile = (taskId: string, h: string) => path.join(keepDir(taskId), 'blobs', h.slice(0, 2), `${h}.gz`)

/** 先写临时文件再改名：写到一半断电，不留下半份读得出来的 */
async function writeWhole(file: string, data: string | Buffer) {
  await mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.${randomUUID().slice(0, 8)}.tmp`
  await writeFile(tmp, data)
  await rename(tmp, file).catch(async (e) => {
    await rm(tmp, { force: true }).catch(() => {})
    throw e
  })
}

/** 每个对话的留底占了多少字节：第一次用时数一遍，之后自己加 */
const used = taskMap<number>('turn-keep 留底占用') // 运行时（task-state 登记，对话删掉时跟着清）：重启后重数

async function sizeOf(dir: string): Promise<number> {
  let n = 0
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => []))
    n += e.isDirectory()
      ? await sizeOf(path.join(dir, e.name))
      : await stat(path.join(dir, e.name)).then(
          (s) => s.size,
          () => 0,
        )
  return n
}

/** 存一份内容，返回它的哈希；这个对话的留底满了返回 undefined */
export async function putBlob(taskId: string, buf: Buffer, max = TASK_MAX): Promise<string | undefined> {
  const h = createHash('sha256').update(buf).digest('hex')
  const file = blobFile(taskId, h)
  if (await stat(file).catch(() => null)) return h
  const total = used.get(taskId) ?? (await sizeOf(path.join(keepDir(taskId), 'blobs')))
  const data = await zip(buf)
  if (total + data.length > max) {
    used.set(taskId, total)
    return undefined
  }
  await writeWhole(file, data)
  used.set(taskId, (used.get(taskId) ?? total) + data.length)
  return h
}

/** 取一份内容；清掉了、坏了返回 undefined（读出来的要和哈希对得上：宁可说没有，也不能把坏的写回用户的文件） */
export async function getBlob(taskId: string, h: string): Promise<Buffer | undefined> {
  try {
    const buf = await unzip(await readFile(blobFile(taskId, h)))
    return createHash('sha256').update(buf).digest('hex') === h ? buf : undefined
  } catch {
    return undefined
  }
}

const openFile = (taskId: string) => path.join(keepDir(taskId), 'open.json')
const spanFile = (taskId: string, id: string) => path.join(keepDir(taskId), 'spans', `${id}.json`)

async function readJson<T>(file: string, schema: z.ZodType<T>): Promise<T | undefined> {
  const text = await readFile(file, 'utf8').catch(() => undefined)
  if (text === undefined) return undefined
  try {
    return schema.parse(JSON.parse(text))
  } catch (e) {
    log.warn('task', '每轮留底的清单读不出来，按没有留底处理', { file, error: (e as Error).message })
    return undefined
  }
}

export const readOpen = (taskId: string) => readJson(openFile(taskId), OpenManifest)
export const writeOpen = (taskId: string, m: OpenManifest) => writeWhole(openFile(taskId), JSON.stringify(m))
export const writeSpan = (taskId: string, m: Manifest) => writeWhole(spanFile(taskId, m.id), JSON.stringify(m))
export const readSpan = (taskId: string, id: string) =>
  safe(id) ? readJson(spanFile(taskId, id), Manifest) : Promise.resolve(undefined)

/** 标记按时间命名（一个对话里不重复）；冒号在 Windows 上不能当文件名 */
const markFile = (taskId: string, at: string) =>
  path.join(keepDir(taskId), 'marks', `${at.replace(/[^\w-]/g, '-')}.json`)
export const writeMark = (taskId: string, m: MarkManifest) => writeWhole(markFile(taskId, m.at), JSON.stringify(m))
export const readMark = (taskId: string, at: string) => readJson(markFile(taskId, at), MarkManifest)

/** 一个对话收好的每一轮，按先后 */
export async function readSpans(taskId: string): Promise<Manifest[]> {
  const names = await readdir(path.join(keepDir(taskId), 'spans')).catch(() => [])
  const all = await Promise.all(names.filter((n) => n.endsWith('.json')).map((n) => readSpan(taskId, n.slice(0, -5))))
  return all.filter((m) => !!m).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
}

export async function dropKept(taskId: string) {
  used.delete(taskId)
  await rm(keepDir(taskId), { recursive: true, force: true })
}

/** 清理时要知道的：对话记录（已经删掉的是 null）、哪些对话正在跑 */
export interface SweepTasks {
  get: (id: string) => Promise<Pick<Task, 'archived' | 'updatedAt' | 'deletedAt'> | null>
  workingTasks: () => { id: string }[]
}

/**
 * 清掉用不上的留底：归档的（留一天，点错了还能取消归档接着撤）、很久没动的、记录已经不在了的。
 * 正在跑的、在回收站里还能恢复的不碰；彻底删掉的跟着对话目录一起没
 */
export async function sweepKept(tasks: SweepTasks, now = Date.now()): Promise<string[]> {
  const out: string[] = []
  for (const e of await readdir(TASK_FILES_DIR, { withFileTypes: true }).catch(() => [])) {
    if (!e.isDirectory() || !safe(e.name) || !(await stat(keepDir(e.name)).catch(() => null))) continue
    const tk = await tasks.get(e.name)
    if (tk?.deletedAt || tasks.workingTasks().some((w) => w.id === e.name)) continue
    if (tk && now - Date.parse(tk.updatedAt) < (tk.archived ? ARCHIVED_DAYS : KEEP_DAYS) * DAY) continue
    await dropKept(e.name).then(
      () => out.push(e.name),
      (err) => log.warn('task', '清理每轮留底失败', { task: e.name, error: (err as Error).message }),
    )
  }
  if (out.length) log.info('task', '清掉了用不上的每轮留底', { tasks: out.length })
  return out
}
