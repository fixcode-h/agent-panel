/**
 * 把一个目录变成要的样子，只换有变化的文件（ADR 0113）。
 * 不整个目录一起换：Windows 上只要有一个文件正被打开，目录就换不动；也不动没变的，正在读它的会话不受影响。
 * 换一个文件时先写在旁边再改名，读的一方看到的不是旧的就是新的，不会是半份
 */
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { readTree } from '../../bundled-skills.ts'
import { retryBusy } from '../../disk/busy-retry.ts'

export interface TreeChange {
  /** 写了哪些、删了哪些（相对路径，/ 分隔） */
  written: string[]
  removed: string[]
}

/** 放着凭据的只给自己读 */
export interface WriteTreeOptions {
  secret?: (rel: string) => boolean
}

/** 删空了的子目录一起清掉；root 自己留着 */
async function dropEmptyDirs(dir: string, root = true): Promise<boolean> {
  let left = 0
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => []))
    if (!e.isDirectory() || !(await dropEmptyDirs(path.join(dir, e.name), false))) left++
  if (left || root) return false
  await retryBusy(() => rm(dir, { recursive: true, force: true }), 5)
  return true
}

/** 要写文件的位置上现在是目录或链接、要建目录的位置上现在是文件：先拿掉 */
async function clearWay(root: string, rel: string) {
  const parts = rel.split('/')
  for (let i = 1; i <= parts.length; i++) {
    const at = path.join(root, ...parts.slice(0, i))
    const st = await lstat(at).catch(() => undefined)
    if (!st) return
    const ok = i < parts.length ? st.isDirectory() : st.isFile()
    if (!ok) return void (await rm(at, { recursive: true, force: true }))
  }
}

/** 换上一个文件：先写在旁边再改名 */
export async function putFile(file: string, buf: Buffer, mode = 0o644) {
  await mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  try {
    await writeFile(tmp, buf, { mode })
    await retryBusy(() => rename(tmp, file))
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => {})
    throw e
  }
}

/** 技能带的脚本要能直接执行 */
const modeOf = (rel: string, secret: boolean) => (secret ? 0o600 : /\.(sh|py|cjs|mjs)$/.test(rel) ? 0o755 : 0o644)

export async function writeTree(
  root: string,
  want: ReadonlyMap<string, Buffer>,
  o: WriteTreeOptions = {},
): Promise<TreeChange> {
  await mkdir(root, { recursive: true })
  const now = new Map(await readTree(root))
  const out: TreeChange = { written: [], removed: [] }
  for (const rel of now.keys())
    if (!want.has(rel)) {
      await retryBusy(() => rm(path.join(root, rel), { force: true }))
      out.removed.push(rel)
    }
  for (const [rel, buf] of want) {
    if (now.get(rel)?.equals(buf)) continue
    await clearWay(root, rel)
    await putFile(path.join(root, rel), buf, modeOf(rel, !!o.secret?.(rel)))
    out.written.push(rel)
  }
  if (out.removed.length) await dropEmptyDirs(root)
  return out
}
