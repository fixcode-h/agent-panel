/**
 * 随包内容放哪（用户 2026-12-16：自带的技能等不再复制到别处，就放软件安装目录）。
 *
 * 随包的文件出包时写进 server.mjs，启动后第一次用到时解到 <安装目录>/resources/<版本>/<种类>/，之后原地读、只读。
 * 仍然写进 server.mjs 再解出来，是因为老版本的「版本更新」只换 server.mjs、dist 和几个固定文件，包里新加的目录到不了安装目录；
 * 这样新装、在线更新、从老版本升上来都走同一套。
 * - 按版本分目录：升级后解到新目录，不去改旧目录里可能正被读着的文件，旧版本的目录解完顺手清掉
 * - 安装目录写不了（Program Files、/opt、macOS 上从下载目录直接打开的 .app）时退到数据目录的 cache/resources/，行为一样
 * - 从源码运行时不解：各种类自己直接读仓库里的目录
 *
 * 用户自己写的内容不放这里（升级会被换掉），留在数据目录
 */
import { createHash, randomUUID } from 'node:crypto'
import { chmod, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { moveDir } from '../disk/busy-retry.ts'
import { log } from '../log.ts'
import { CACHE_DIR } from '../store.ts'
import { appDir, currentVersion } from './app.ts'

const STAMP = '.stamp'
const version = () => currentVersion() || 'dev'

/** 随包内容的两个候选位置：安装目录优先，写不了时用数据目录的缓存 */
export const resourceRoots = () => [path.join(appDir(), 'resources'), path.join(CACHE_DIR, 'resources')]

const stampOf = (files: Map<string, Buffer>) => {
  const h = createHash('sha1')
  for (const [rel, buf] of [...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) h.update(`${rel}\0`).update(buf)
  return h.digest('hex')
}

async function writeAll(dir: string, files: Map<string, Buffer>, stamp: string) {
  for (const [rel, buf] of files) {
    const file = path.join(dir, rel)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, buf)
    // 脚本要能直接执行（写进 server.mjs 时文件权限丢了，按扩展名补上）
    if (/\.(sh|py|cjs|mjs)$/.test(rel)) await chmod(file, 0o755).catch(() => {})
  }
  await writeFile(path.join(dir, STAMP), stamp, 'utf8')
}

/** 在 root 下放好这一版的 kind：已经是这一份就不动；先写到旁边再换上，不会读到写了一半的 */
async function place(root: string, kind: string, files: Map<string, Buffer>, stamp: string) {
  const dir = path.join(root, version(), kind)
  if ((await readFile(path.join(dir, STAMP), 'utf8').catch(() => '')) === stamp) return dir
  const next = `${dir}.next-${process.pid}-${randomUUID().slice(0, 8)}`
  try {
    await rm(next, { recursive: true, force: true })
    await writeAll(next, files, stamp)
    await rm(dir, { recursive: true, force: true })
    await moveDir(next, dir)
  } catch (e) {
    await rm(next, { recursive: true, force: true }).catch(() => {})
    throw e
  }
  return dir
}

/** 清掉别的版本留下的目录（两个候选位置都清）：失败不要紧，下次启动再清 */
async function prune(keep: string) {
  for (const root of resourceRoots())
    for (const d of await readdir(root).catch(() => [] as string[]))
      if (d !== keep) await rm(path.join(root, d), { recursive: true, force: true }).catch(() => {})
}

const ready = new Map<string, Promise<string>>() // 模块状态：运行时，每种内容一个进程里只解一次

/**
 * 把一种随包内容（相对路径 → 文件内容）放好，返回它所在的目录。同一种内容一个进程里只放一次。
 * 两个位置都写不了时抛错，由调用方决定怎么办
 */
export function ensureResources(kind: string, files: () => Map<string, Buffer>): Promise<string> {
  let got = ready.get(kind)
  if (!got) {
    got = (async () => {
      const all = files()
      const stamp = stampOf(all)
      const [app, cache] = resourceRoots()
      let dir: string
      try {
        dir = await place(app!, kind, all, stamp)
      } catch (e) {
        log.info('resources', `安装目录写不了，随包的 ${kind} 放到数据目录的缓存里`, { error: (e as Error).message })
        dir = await place(cache!, kind, all, stamp)
      }
      void prune(version())
      return dir
    })()
    ready.set(kind, got)
    got.catch(() => ready.delete(kind))
  }
  return got
}

/** 测试用：换了目录后重新解 */
export function resetResources() {
  ready.clear()
}
