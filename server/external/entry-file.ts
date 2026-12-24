/**
 * mount/entry.json 和 mount/projects.json（ADR 0114，格式见 shared/external/files.ts）：转接程序靠 entry.json 知道面板
 * 开着没有、在哪个端口、清单变没变（rev）。转接程序随时在读，写一律先写临时文件再改名
 */
import { readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import {
  FILE_VERSION,
  MOUNT_FILES,
  parseEntry,
  type EntryFile,
  type ProjectsFile,
} from '../../shared/external/files.ts'
import { log } from '../log.ts'
import { mountRoot } from '../mounts/dir/paths.ts'
import { writeJsonAtomic } from '../store.ts'
import { detectVcs } from '../vcs/detect.ts'
import { externalDeps } from './deps.ts'

const entryPath = () => path.join(mountRoot(), MOUNT_FILES.entry)

/** 接不接调用：还没准备好、正在退出时回「稍后再试」，转接程序会看着 entry.json 等 */
export const entryOpen = () => !!entry && !leaving

/** 内容变了多久之后写一次：一次操作常常连着变好几处（改勾选、插件重启、项目存盘） */
const SETTLE_MS = 300

// 从现在的时间数起：面板重启后不会碰巧和上一次的一样，转接程序只看「变没变」
let rev = Date.now() // 模块状态：运行时，只用来看变没变，重启后从新的时间数起
let entry: EntryFile | undefined // 模块状态：会话，监听成功后才有
let leaving = false // 模块状态：会话，已经在退出或重启：之后不再写回「开着」
let timer: ReturnType<typeof setTimeout> | undefined // 模块状态：排队，还没写的那一次
let queue: Promise<void> = Promise.resolve() // 模块状态：排队，写文件一个个来

/** 清单的版本：勾选、权限、插件、项目变了就不一样，按它记清单缓存 */
export const currentRev = () => rev

/** 写不进去（磁盘满、没权限）不影响面板自己用：外面的调用会说面板没开，原因在日志里 */
function write(what: string, fn: () => Promise<void>): Promise<void> {
  const run = queue.then(fn).catch((e) => log.warn('external', `${what}没写成`, { error: (e as Error).message }))
  queue = run
  return run
}

const writeEntry = () =>
  write(MOUNT_FILES.entry, async () => {
    if (entry) await writeJsonAtomic(entryPath(), { ...entry, rev })
  })

/** 接入过的项目：钩子程序在面板没开时用。目录都没设的项目（还没选目录）不写 */
async function projectRows(): Promise<ProjectsFile['projects']> {
  const list = (await externalDeps().projects()).filter((p) => p.path?.trim())
  return Promise.all(
    list.map(async (p) => ({
      id: p.id,
      name: p.name,
      root: p.path.replaceAll('\\', '/'),
      p4: (await detectVcs(p.path).catch(() => undefined))?.vcs === 'p4',
    })),
  )
}

const writeProjects = () =>
  write(MOUNT_FILES.projects, async () => {
    const file: ProjectsFile = { v: FILE_VERSION, projects: await projectRows() }
    await writeJsonAtomic(path.join(mountRoot(), MOUNT_FILES.projects), file)
  })

/** 面板开着了：之后转接程序就会连过来 */
export async function openEntry(port: number): Promise<void> {
  if (leaving) return
  entry = {
    v: FILE_VERSION,
    port,
    pid: process.pid,
    version: externalDeps().version,
    startedAt: new Date().toISOString(),
    rev,
  }
  await writeEntry()
  await writeProjects()
}

/** 勾选、权限、插件、项目变了：rev 马上换（清单缓存按它作废），文件合并几次一起写 */
export function externalChanged(): void {
  rev++
  if (!entry || leaving || timer) return
  timer = setTimeout(() => {
    timer = undefined
    if (leaving) return
    void writeEntry()
    void writeProjects()
  }, SETTLE_MS)
  timer.unref?.()
}

/** 只删自己写的：更新后新面板可能已经写上它的了 */
function removeOwn() {
  try {
    const now = parseEntry(readFileSync(entryPath(), 'utf8'))
    if (now && now !== 'newer' && now.pid === process.pid) rmSync(entryPath(), { force: true })
  } catch {
    // 本来就没有，或者删不掉：转接程序还会核对进程在不在
  }
}

const stopWriting = () => {
  leaving = true
  clearTimeout(timer)
  timer = undefined
}

/** 正常退出：删掉。已经写过「正在重启」的留着，重启时进程也是从退出那条路走的 */
export async function closeEntry(): Promise<void> {
  if (entry?.restarting) return
  stopWriting()
  await queue
  removeOwn()
}

/** 出错退出，只来得及同步做 */
export function closeEntryNow(): void {
  if (entry?.restarting) return
  stopWriting()
  removeOwn()
}

/** 马上要重启（更新、改设置）：转接程序看到会等面板回来，不回「面板没开」 */
export async function markRestarting(): Promise<void> {
  if (!entry || entry.restarting) return
  stopWriting()
  entry = { ...entry, restarting: new Date().toISOString() }
  await writeEntry()
}
