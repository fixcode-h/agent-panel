/**
 * 数据升级前的整份备份：跑迁移之前把「面板自己管格式」的数据压缩留一份，退回旧版本时能连数据一起换回去。
 *
 * 以前只在迁移里逐个文件留改动前的样子（backup/<NNNN>-<名字>/）：没被那次迁移碰到、升级后才写成新格式的文件
 * （新对话、之后改过的设置）旧程序照样读不全，拼不出一份完整的旧数据（2026-12-23）。
 *
 * 一份一个目录 backup/data-v<四位数据版本>-<时间>/：
 *   snapshot.json      数据版本、时间、哪个面板版本升级时留的
 *   data-version.json  当时的版本文件，还原时一起换回
 *   files/<相对路径>.gz 逐个文件压缩（对话是文本，压完大约剩五分之一），坏一个看得出是哪个
 * 先写进 .part 再改名：只有完整的一份才会被当成备份
 */
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import { copyFile, lstat, mkdir, readdir, readlink, rename, rm, stat, symlink } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createGunzip, createGzip } from 'node:zlib'
import { z } from 'zod'
import { pad2 } from '../../shared/datetime.ts'
import { log } from '../log.ts'
import { VERSION_FILE, writeDataVersion } from '../migrations/version-file.ts'
import { DATA_DIR, readJson, writeJsonAtomic } from '../store.ts'
import { currentVersion } from '../paths/app.ts'

export const BACKUP_ROOT = 'backup'

/**
 * 备份哪些：面板自己管格式、迁移会改的。新迁移要改的文件不在这里就加进来（漏了的由 ctx.backup 逐个留，但退回时换不回去）。
 * 附件、对话工作目录、Agent 产出的文件（tasks/files）、插件和插件数据不在内：它们不跟着数据版本变，体积又大，退回时原地不动
 */
export const SNAPSHOT_PATHS = [
  'settings.json',
  'config',
  'projects',
  'tasks/chats',
  'tasks/projects',
  'tasks/summaries.json',
  'chat-memory.json',
  'command-rules.json',
  'command-times.json',
  'frp/config.json',
  'project-skills',
  'user-skills',
]

/**
 * 留几份。能退回的是上一个版本和「最近的版本」列的 10 个；数据升级最密的一段（v0.29.239–250，2026-12-10 到 11）
 * 十个版本里升了 4 次，5 份够退到列表里最老的那个。以前的规则是 3 个，那一段就不够
 */
export const SNAPSHOT_KEEP = 5
/** 几份加起来最多占多少（压缩后）：对话特别多的数据目录不能因为备份把盘占满。最新的一份不受它限制 */
export const SNAPSHOT_MAX_BYTES = 2 * 1024 ** 3

const PREFIX = 'data-v'
const PART = '.part'
const META = 'snapshot.json'
const FILES = 'files'
/** 同时压几个文件：压缩在 libuv 线程池里做（默认 4 个线程），再多只是排队 */
const PARALLEL = 6

const Meta = z.object({
  /** 备份里的数据是第几版 */
  dataVersion: z.number().int(),
  at: z.string(),
  /** 哪个面板版本升级数据时留的 */
  app: z.string(),
  /** 那次升级做完了没有：没做完的下次启动接着升级，沿用这一份，不拿迁了一半的数据再留 */
  done: z.boolean(),
  files: z.number().int(),
  /** 原始大小和压缩后占的大小 */
  bytes: z.number(),
  stored: z.number(),
  paths: z.array(z.string()),
  /** 技能目录里可能有符号链接：相对路径 → 指向 */
  links: z.record(z.string(), z.string()).optional(),
})
export type Snapshot = z.infer<typeof Meta> & { id: string; dir: string }

const posix = (p: string) => p.split(path.sep).join('/')
/** 这个文件（相对数据目录）在不在整份备份里 */
export const inSnapshot = (rel: string) =>
  SNAPSHOT_PATHS.some((p) => posix(rel) === p || posix(rel).startsWith(`${p}/`))

interface Found {
  files: { rel: string; mode: number }[]
  links: Record<string, string>
}

/** 目录里的全部文件（相对 root）；读的时候已经没了的跳过，原子写的临时文件不算数据 */
async function walk(root: string, rel: string, out: Found): Promise<Found> {
  const full = path.join(root, rel)
  const s = await lstat(full).catch(() => undefined)
  if (s?.isSymbolicLink()) out.links[rel] = await readlink(full)
  else if (s?.isFile() && !rel.endsWith('.tmp')) out.files.push({ rel, mode: s.mode & 0o777 })
  else if (s?.isDirectory()) for (const n of await readdir(full)) await walk(root, path.posix.join(rel, n), out)
  return out
}

/** 几个一组地做：有一个出错就不再开新的，等手上的都停下再抛（调用方接着要删目录，不能还有人在往里写） */
async function each<T>(list: T[], fn: (x: T) => Promise<void>) {
  const left = [...list].reverse()
  const errors: unknown[] = []
  await Promise.all(
    Array.from({ length: PARALLEL }, async () => {
      while (left.length && !errors.length) await fn(left.pop()!).catch((e) => errors.push(e))
    }),
  )
  if (errors.length) throw errors[0]
}

const rootOf = (dataDir: string) => path.join(dataDir, BACKUP_ROOT)
const names = async (dataDir: string) =>
  (await readdir(rootOf(dataDir)).catch(() => [] as string[])).filter((n) => n.startsWith(PREFIX))

/** 现有的整份备份，新的在前；没写完的、认不出的不算 */
export async function listSnapshots(dataDir = DATA_DIR): Promise<Snapshot[]> {
  const out: Snapshot[] = []
  for (const id of await names(dataDir)) {
    if (id.endsWith(PART)) continue
    const dir = path.join(rootOf(dataDir), id)
    const meta = Meta.safeParse(await readJson(path.join(dir, META)))
    if (meta.success) out.push({ ...meta.data, id, dir })
  }
  return out.sort((a, b) => b.at.localeCompare(a.at))
}

/** 只认得到 reads 版的程序能用哪一份：数据版本不比它新的里面最近的一份（更旧的它自己会升上来） */
export const pickSnapshot = (list: Snapshot[], reads: number) => list.find((s) => s.dataVersion <= reads)

const drop = (dir: string) => rm(dir, { recursive: true, force: true, maxRetries: 5 })

/** 留一份：from 是现在的数据版本。中途出错就删掉写了一半的，把错抛给调用方 */
export async function takeSnapshot(from: number, dataDir = DATA_DIR): Promise<Snapshot> {
  // 上次写到一半面板就退出的
  for (const n of await names(dataDir)) if (n.endsWith(PART)) await drop(path.join(rootOf(dataDir), n))
  const d = new Date()
  const stamp = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`
  const base = `${PREFIX}${String(from).padStart(4, '0')}-${stamp}`
  let id = base
  for (let i = 2; existsSync(path.join(rootOf(dataDir), id)); i++) id = `${base}-${i}`
  const dir = path.join(rootOf(dataDir), id)
  const part = dir + PART
  try {
    const found: Found = { files: [], links: {} }
    for (const p of SNAPSHOT_PATHS) await walk(dataDir, p, found)
    let bytes = 0
    let stored = 0
    await each(found.files, async ({ rel, mode }) => {
      const to = path.join(part, FILES, `${rel}.gz`)
      await mkdir(path.dirname(to), { recursive: true })
      const src = createReadStream(path.join(dataDir, rel))
      // 权限照原样：设置里有密钥，备份也只给本人读
      await pipeline(src, createGzip({ level: 1 }), createWriteStream(to, { mode }))
      bytes += src.bytesRead
      stored += (await stat(to)).size
    })
    await mkdir(part, { recursive: true })
    const version = path.join(dataDir, VERSION_FILE)
    if (existsSync(version)) await copyFile(version, path.join(part, VERSION_FILE))
    else await writeDataVersion(part, { version: from, history: [] })
    const meta: z.infer<typeof Meta> = {
      dataVersion: from,
      at: d.toISOString(),
      app: currentVersion(),
      done: false,
      files: found.files.length,
      bytes,
      stored,
      paths: SNAPSHOT_PATHS,
      ...(Object.keys(found.links).length ? { links: found.links } : {}),
    }
    await writeJsonAtomic(path.join(part, META), meta)
    await rename(part, dir)
    return { ...meta, id, dir }
  } catch (e) {
    await drop(part).catch(() => {})
    throw e
  }
}

/** 解到 root 下（保持相对路径）。gzip 自带校验，坏了会抛错；文件数和留的时候对不上也不用 */
export async function unpackSnapshot(s: Snapshot, root: string) {
  const { files } = await walk(path.join(s.dir, FILES), '', { files: [], links: {} })
  if (files.length !== s.files) throw new Error(`备份 ${s.id} 不完整：应有 ${s.files} 个文件，只剩 ${files.length} 个`)
  await each(files, async ({ rel, mode }) => {
    const to = path.join(root, rel.slice(0, -'.gz'.length))
    await mkdir(path.dirname(to), { recursive: true })
    await pipeline(createReadStream(path.join(s.dir, FILES, rel)), createGunzip(), createWriteStream(to, { mode }))
  })
  for (const [rel, target] of Object.entries(s.links ?? {})) {
    await mkdir(path.dirname(path.join(root, rel)), { recursive: true })
    // Windows 上没有权限建符号链接时只是少这一个链接，不让整份还原不了
    await symlink(target, path.join(root, rel)).catch((e) =>
      log.warn('data', '备份里的链接没建成', { rel, error: String(e) }),
    )
  }
}

/** 那次升级做完了（或者不会再接着做了）：标上，再清掉多出来的 */
export async function settleSnapshots(dataDir = DATA_DIR) {
  for (const s of await listSnapshots(dataDir)) {
    if (s.done) continue
    const { id: _id, dir, ...meta } = s
    await writeJsonAtomic(path.join(dir, META), { ...meta, done: true })
  }
  let total = 0
  for (const [i, s] of (await listSnapshots(dataDir)).entries()) {
    total += s.stored
    if (i === 0 || (i < SNAPSHOT_KEEP && total <= SNAPSHOT_MAX_BYTES)) continue
    await drop(s.dir).catch((e) => log.warn('data', '多出来的升级前备份没删掉', { dir: s.dir, error: String(e) }))
  }
}
