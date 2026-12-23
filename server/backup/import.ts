/**
 * 整份换掉数据（导入备份、退回旧版本时还原升级前的备份、把换下来的那份换回来，见 restore.ts）：
 * 先把新的整份写到旁边、核对过，再按改名换上，旧数据留一份。
 *
 * 以前是先删掉现有的再一个个写：写到一半失败（磁盘满、文件被占用、面板被关掉）旧数据已经没了，新的又不全。
 * 现在换一次一个目录 `backup/import-<时间>/`，全程记着做到哪一步（import.json 的 state）：
 *
 *   staging   备份写进里面的 `.new/`，数据目录一个字节没动；这时退出，下次启动删掉就行
 *   swapping  逐类改名：现有的挪进这个目录（保持原来的相对路径），`.new/` 里的换上去；
 *             哪一步失败都倒着改名换回来，这时退出由下次启动的 recoverImports 换回来
 *   done      换好了，旧数据就留在这个目录里（只留最近 KEEP 份）
 *   recovered 上次没做完、启动时已经换回原样，留着标记给界面提示一次
 *
 * 改名都在数据目录里面（同一个盘），换的那一下很快，也不会出现写到一半的文件
 */
import { existsSync } from 'node:fs'
import { copyFile, lstat, mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { SWAP_WHY, type ImportRecord, type SwapWhy } from '../../shared/data.ts'
import { pad2 } from '../../shared/datetime.ts'
import { t } from '../../shared/i18n.ts'
import { isBusyError, retryBusy } from '../disk/busy-retry.ts'
import { log } from '../log.ts'
import { VERSION_FILE, readDataVersion } from '../migrations/version-file.ts'
import { DATA_DIR, readJson, resetCaches, writeJsonAtomic } from '../store.ts'
import { keepMachineFiles } from './machine-files.ts'
import { BACKUP_ROOT } from './snapshot.ts'

/** 导入留下的旧数据最多留几份：每份都可能和整个数据目录一样大 */
const KEEP = 3
const MARK = 'import.json'
/** 备份的内容先写在这里，全部写完、核对过才换上 */
const NEW = '.new'
/** 换回原样时从数据目录挪开的那份（导入进来的） */
const REPLACED = 'replaced'
/** 挪走旧的和换上新的之间，别处写盘又建出来的同名目录 */
const STRAY = 'stray'
/** 数据版本号：换上之后要重跑迁移，会改它；换回旧数据时也要换回来，手工把旧数据拷回去时也用得上 */
const VERSION = VERSION_FILE

const Mark = z.object({
  state: z.enum(['staging', 'swapping', 'done', 'recovered']),
  at: z.string(),
  kinds: z.array(z.string()),
  /** 要整体换掉的路径（相对数据目录）：had = 数据目录里原来有，has = 备份里有 */
  paths: z.array(z.object({ rel: z.string(), had: z.boolean(), has: z.boolean() })),
  /** 没能换回原样的原因：旧数据还在这个目录里，下次启动再试 */
  error: z.string().optional(),
  /** 用户看过「上次导入没做完」的提示了 */
  seen: z.boolean().optional(),
  /** 为什么换：没有的是导入（2026-12-23 以前只有它会用到这里） */
  why: z.enum(SWAP_WHY).optional(),
})
type Mark = z.infer<typeof Mark>
/** 一次导入：它的目录、数据目录、做到哪一步，和改名用的函数（测试换成会失败的，稳定复现文件被占用） */
interface Job {
  dataDir: string
  dir: string
  mark: Mark
  rename: typeof rename
}

/** 导入没成：message 直接给用户看，写清数据现在是什么样、旧数据在哪 */
export class ImportError extends Error {
  /** 接口回的状态码：备份文件本身有问题 400，现在不能导入 409，写盘出错 500 */
  status: 400 | 409 | 500
  constructor(message: string, status: 400 | 409 | 500 = 500) {
    super(message)
    this.status = status
  }
}

const exists = (p: string) =>
  lstat(p).then(
    () => true,
    () => false,
  )
const saveMark = (j: Job) => writeJsonAtomic(path.join(j.dir, MARK), j.mark)

/** 出错原因；文件被占用时补一句怎么办（Windows 上只有一个 EPERM，用户看不懂） */
function reason(e: unknown) {
  const msg = (e as Error)?.message ?? String(e)
  return isBusyError(e)
    ? t('{error}（数据目录里的文件正被占用，关掉还在跑的后台命令、Agent 进程和打开着的文件再试）', { error: msg })
    : msg
}

async function newJob(dataDir: string, kinds: string[], why: SwapWhy, io: typeof rename): Promise<Job> {
  const d = new Date()
  const stamp = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`
  const base = path.join(dataDir, BACKUP_ROOT, `import-${stamp}`)
  let dir = base
  for (let i = 2; existsSync(dir); i++) dir = `${base}-${i}`
  const mark: Mark = { state: 'staging', at: d.toISOString(), kinds, paths: [], why }
  const job: Job = { dataDir, dir, mark, rename: io }
  await saveMark(job)
  return job
}

/** 把导出的备份整份写进 root（`.new/`），再逐个核对大小：写盘没报错但没写全的（网络盘、磁盘满）在这里拦住 */
async function stage(root: string, files: Record<string, string>, mode: (rel: string) => number | undefined) {
  const sizes: [full: string, bytes: number][] = []
  for (const [rel, b64] of Object.entries(files)) {
    const full = path.resolve(root, ...rel.split('/'))
    // 第二道：不管前面的路径校验漏了什么写法，落盘位置必须在这个目录里
    if (!full.startsWith(root + path.sep))
      throw new ImportError(t('数据文件里有不认识的路径：{path}', { path: rel }), 400)
    const data = Buffer.from(b64, 'base64')
    // Buffer.from 遇到不是 base64 的字符会悄悄跳过，解出来就短了：按长度对一遍
    const chars = b64.replace(/=+$/, '').length
    if (chars % 4 === 1 || data.length !== Math.floor((chars * 3) / 4))
      throw new ImportError(t('备份文件里「{path}」的内容不完整，没有导入，现有的数据没有变', { path: rel }), 400)
    await mkdir(path.dirname(full), { recursive: true })
    const m = mode(rel)
    await writeFile(full, data, m === undefined ? undefined : { mode: m })
    sizes.push([full, data.length])
  }
  for (const [full, bytes] of sizes) {
    const got = (await stat(full)).size
    if (got !== bytes)
      throw new Error(
        t('「{path}」没有写完整（应有 {want} 字节，实际 {got}）', {
          path: path.relative(root, full),
          want: bytes,
          got,
        }),
      )
  }
}

/** 把数据目录里现在的这一份挪到导入目录下的 where/ 里；同一个路径挪过就换个名字，不盖掉前一次的 */
async function setAside(job: Job, rel: string, where: string) {
  const live = path.join(job.dataDir, rel)
  if (!(await exists(live))) return
  let to = path.join(job.dir, where, rel)
  for (let i = 2; await exists(to); i++) to = path.join(job.dir, where, `${rel}.${i}`)
  await mkdir(path.dirname(to), { recursive: true })
  await job.rename(live, to)
}

/** 逐类换上：旧的挪进导入目录，新的从 `.new/` 改名过去 */
async function swap(job: Job) {
  for (const p of job.mark.paths) {
    const live = path.join(job.dataDir, p.rel)
    const old = path.join(job.dir, p.rel)
    if (p.had) {
      await mkdir(path.dirname(old), { recursive: true })
      await retryBusy(() => job.rename(live, old))
    }
    if (p.has)
      await retryBusy(async () => {
        await setAside(job, p.rel, STRAY)
        await job.rename(path.join(job.dir, NEW, p.rel), live)
      })
  }
}

/**
 * 换回原样：倒着看每一类做到了哪一步，只认盘上的样子，不靠内存里的记录，所以崩溃后、重试时都能接着换。
 * 旧的已经挪走（在导入目录里）→ 把换上去的挪开、旧的改名回来；旧的还没挪走 → 这一类没动过
 */
async function rollback(job: Job) {
  for (const p of [...job.mark.paths].reverse()) {
    const old = path.join(job.dir, p.rel)
    if (await exists(old)) {
      // 两步一起重试（和 swap 一样）：等占用的那几秒里别处可能又写盘建出同名目录，只重试改名会一直失败
      await retryBusy(async () => {
        await setAside(job, p.rel, REPLACED)
        await job.rename(old, path.join(job.dataDir, p.rel))
      })
      continue
    }
    // 原来没有这一类、备份里带来的：挪开就是原样。挪开过一次的不再挪，那之后数据目录里的是用户新写的
    const placed = p.has && !(await exists(path.join(job.dir, NEW, p.rel)))
    if (!p.had && placed && !(await exists(path.join(job.dir, REPLACED, p.rel))))
      await retryBusy(() => setAside(job, p.rel, REPLACED))
  }
  const version = path.join(job.dir, VERSION)
  if (existsSync(version)) await copyFile(version, path.join(job.dataDir, VERSION))
}

const drop = (dir: string) => rm(dir, { recursive: true, force: true, maxRetries: 5 })

/** 正在换数据：换目录的过程中不能再换一次，也不能清理数据。导入、还原、退回版本共用这一把锁 */
let swapping = false // 模块状态：排队，同一时间只换一份
export const swappingData = () => swapping
export async function lockData<T>(fn: () => Promise<T>): Promise<T> {
  if (swapping) throw new ImportError(t('正在导入数据，等它完成后再操作'), 409)
  swapping = true
  try {
    return await fn()
  } finally {
    swapping = false
  }
}

/** 所有导入目录和它们的标记，新的在前；认不出标记的（不是面板建的）不管 */
async function jobs(dataDir: string): Promise<Job[]> {
  const root = path.join(dataDir, BACKUP_ROOT)
  const names = (await readdir(root).catch(() => [] as string[])).filter((n) => n.startsWith('import-'))
  const out: Job[] = []
  for (const n of names) {
    const mark = Mark.safeParse(await readJson(path.join(root, n, MARK)))
    if (mark.success) out.push({ dataDir, dir: path.join(root, n), mark: mark.data, rename })
  }
  return out.sort((a, b) => b.mark.at.localeCompare(a.mark.at))
}

/** 只留最近几份旧数据；没换完的不删，那里面是唯一的一份 */
async function prune(dataDir: string) {
  const old = (await jobs(dataDir)).filter((j) => j.mark.state === 'done' || j.mark.state === 'recovered')
  for (const j of old.slice(KEEP))
    await drop(j.dir).catch((e) => log.warn('data', '多出来的导入旧数据没删掉', { dir: j.dir, error: String(e) }))
}

export interface SwapOptions {
  dataDir?: string
  why: SwapWhy
  /** 界面上列旧数据时写的类别（shared/data.ts 的 DATA_KINDS） */
  kinds: string[]
  /** 要整体替换的路径（相对数据目录，文件或目录） */
  paths: string[]
  /** 把新的整份写进这个目录（保持相对路径）；抛错就什么都没换 */
  fill: (root: string) => Promise<void>
  /** 换上之前再问一次能不能动：写暂存要一会儿，这期间可能有任务开始了。返回不能动的原因 */
  blocked?: () => string
  /** 换上之后要做的（跑迁移、写数据版本）：抛错就全部换回 */
  after?: () => Promise<void>
  rename?: typeof rename
}

export interface ImportOptions extends Omit<SwapOptions, 'why' | 'fill'> {
  /** 备份里的文件：相对路径（/ 分隔）→ base64 */
  files: Record<string, string>
  /** 个别文件的权限（设置里有密钥，只给本人读写） */
  mode?: (rel: string) => number | undefined
}

/** 导入一份导出的备份，返回旧数据留在哪个目录 */
export const importFiles = ({ files, mode, ...o }: ImportOptions) =>
  swapData({ ...o, why: 'import', fill: (root) => stage(root, files, mode ?? (() => undefined)) })

/** 整份换上，返回旧数据留在哪个目录；失败抛 ImportError，数据目录是原来的样子 */
export async function swapData(o: SwapOptions): Promise<string> {
  const dataDir = path.resolve(o.dataDir ?? DATA_DIR)
  // 上一次没能换回来的还挂着：这时再换一层，旧数据是哪份就说不清了
  const stuck = (await jobs(dataDir)).find((j) => j.mark.state === 'swapping')
  if (stuck)
    throw new ImportError(t('上次导入没做完，原来的数据还在 {dir}。先重启面板换回来，再导入', { dir: stuck.dir }), 409)
  let job: Job | undefined
  try {
    job = await newJob(dataDir, o.kinds, o.why, o.rename ?? rename)
    const root = path.join(job.dir, NEW)
    await mkdir(root, { recursive: true })
    await o.fill(root)
    await keepMachineFiles(dataDir, root, o.paths, o.why)
    const why = o.blocked?.()
    if (why) throw new ImportError(why, 409)
    const version = path.join(dataDir, VERSION)
    if (existsSync(version)) await copyFile(version, path.join(job.dir, VERSION))
    for (const rel of o.paths)
      job.mark.paths.push({
        rel,
        had: await exists(path.join(dataDir, rel)),
        has: await exists(path.join(job.dir, NEW, rel)),
      })
    job.mark.state = 'swapping'
    await saveMark(job)
  } catch (e) {
    if (job) await drop(job.dir).catch(() => {})
    if (e instanceof ImportError) throw e
    throw new ImportError(
      o.why === 'import'
        ? t('没有导入，现有的数据没有变：{error}', { error: reason(e) })
        : t('没有还原，现有的数据没有变：{error}', { error: reason(e) }),
    )
  }
  try {
    await swap(job)
    await o.after?.()
    job.mark.state = 'done'
    await saveMark(job)
  } catch (e) {
    throw await undo(job, reason(e))
  } finally {
    // 换上了或换回了，内存里读过的都不作数
    resetCaches()
  }
  await drop(path.join(job.dir, NEW)).catch(() => {})
  await prune(dataDir)
  return job.dir
}

/** 换到一半出错：换回原样，返回要抛给用户的错。换不回来时标记留着，下次启动再试 */
async function undo(job: Job, error: string) {
  job.mark.state = 'swapping'
  try {
    await rollback(job)
    // 先记成已换回再删目录：删到一半剩下标记时，下次启动不会拿它再换一遍、把之后写的数据挪走
    job.mark.state = 'recovered'
    job.mark.seen = true
    await saveMark(job).catch(() => {})
    await drop(job.dir).catch(() => {})
    log.warn('data', '换数据失败，已换回原来的数据', { why: job.mark.why, error })
    return new ImportError(
      job.mark.why === 'import'
        ? t('导入失败，已经换回原来的数据：{error}', { error })
        : t('还原失败，已经换回原来的数据：{error}', { error }),
    )
  } catch (e) {
    job.mark.error = reason(e)
    await saveMark(job).catch(() => {})
    log.error('data', '导入失败，原来的数据没能换回来', { dir: job.dir, error, rollback: job.mark.error })
    return new ImportError(
      t('导入失败：{error}。原来的数据也没能换回来（{rollback}），都还在 {dir}，重启面板会再换一次', {
        error,
        rollback: job.mark.error,
        dir: job.dir,
      }),
    )
  }
}

/** 已经换好的又不要了（退回旧版本时程序没换成）：把旧的换回来，换上去的那份丢掉。换不回来抛错，下次启动再试 */
export async function revertSwap(dir: string, dataDir = DATA_DIR) {
  const job = (await jobs(path.resolve(dataDir))).find((j) => path.resolve(j.dir) === path.resolve(dir))
  if (job?.mark.state !== 'done') return
  job.mark.state = 'swapping'
  await saveMark(job)
  try {
    await rollback(job)
    job.mark.state = 'recovered'
    job.mark.seen = true
    await saveMark(job)
    await drop(job.dir).catch(() => {})
  } finally {
    resetCaches()
  }
}

/** 换下来留着的一份旧数据：在哪、里面有哪几块、是第几版（没有版本文件的不知道） */
export async function keptData(dir: string, dataDir = DATA_DIR) {
  const job = (await jobs(path.resolve(dataDir))).find((j) => path.resolve(j.dir) === path.resolve(dir))
  if (job?.mark.state !== 'done') return undefined
  const { missing, version } = await readDataVersion(job.dir)
  return { dir: job.dir, mark: job.mark, version: missing ? undefined : version }
}
/** 留着的那份已经换回来用上了：里面的内容和现在的数据是同一份，不用再留 */
export const dropKept = (dir: string) => drop(dir)

/**
 * 启动时（跑迁移、读任何数据之前）：上次导入没做完就退出的，换回原样。
 * 换不回来（文件被占用）不拦启动，标记留着、界面提示旧数据在哪，下次启动再试
 */
export async function recoverImports(dataDir = DATA_DIR) {
  for (const j of await jobs(path.resolve(dataDir))) {
    if (j.mark.state === 'staging') {
      // 还没碰数据目录：写了一半的暂存删掉就行
      await drop(j.dir).catch((e) => log.warn('data', '没做完的导入没清掉', { dir: j.dir, error: String(e) }))
      continue
    }
    if (j.mark.state !== 'swapping') continue
    try {
      await rollback(j)
      j.mark.state = 'recovered'
      delete j.mark.error
      await saveMark(j)
      await drop(path.join(j.dir, NEW)).catch(() => {})
      log.warn('data', '上次导入没做完，已换回原来的数据', { dir: j.dir, kinds: j.mark.kinds.join(',') })
    } catch (e) {
      j.mark.error = reason(e)
      await saveMark(j).catch(() => {})
      log.error('data', '上次导入没做完，原来的数据没能换回来', { dir: j.dir, error: j.mark.error })
    }
  }
}

/** 给界面的：导入前的旧数据留在哪，和要提示一次的（上次没做完的） */
export async function importRecords(dataDir = DATA_DIR): Promise<ImportRecord[]> {
  const state = { done: 'kept', recovered: 'recovered', swapping: 'stuck' } as const
  return (await jobs(path.resolve(dataDir))).flatMap(({ dir, mark: m }) =>
    // 原来就是空的（新装的面板上导入）：没有旧数据可留，不列
    m.state === 'staging' || (m.state === 'recovered' && m.seen) || (m.state === 'done' && !m.paths.some((p) => p.had))
      ? []
      : [
          {
            dir,
            at: m.at,
            kinds: m.kinds,
            state: state[m.state],
            why: m.why ?? 'import',
            ...(m.error && { error: m.error }),
          },
        ],
  )
}

/** 留着的旧数据里最近一次是什么时候换下来的（毫秒），没有的是 0：在那之前传的附件它可能还在用 */
export const lastSwap = async (dataDir = DATA_DIR) =>
  Math.max(0, ...(await importRecords(dataDir)).filter((r) => r.state !== 'recovered').map((r) => Date.parse(r.at)))

/** 「上次导入没做完，已换回」看过了：不再提示 */
export async function importsSeen(dataDir = DATA_DIR) {
  for (const j of await jobs(path.resolve(dataDir)))
    if (j.mark.state === 'recovered' && !j.mark.seen) {
      j.mark.seen = true
      await saveMark(j)
    }
}
