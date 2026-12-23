/**
 * 程序和数据版本对不上时：算出会缺什么、有没有能还原的备份，以及把备份（或以前换下来的那份数据）换上。
 * 换的过程和导入备份是同一套（import.ts 的 swapData）：先写好核对过再改名，现有的那份留着、还能换回来
 */
import { copyFile, cp, mkdir, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import type { DataGap, SnapshotInfo } from '../../shared/data.ts'
import { t } from '../../shared/i18n.ts'
import { DATA_VERSION, MIGRATIONS, MIN_DATA_VERSION, runMigrations } from '../migrations/index.ts'
import { VERSION_FILE, migrateFrom, readDataVersion, type VersionFile } from '../migrations/version-file.ts'
import { DATA_DIR } from '../store.ts'
import { ImportError, dropKept, keptData, swapData } from './import.ts'
import { listSnapshots, pickSnapshot, SNAPSHOT_KEEP, unpackSnapshot, type Snapshot } from './snapshot.ts'

export const snapshotInfo = ({ id, at, dataVersion, app, stored }: Snapshot): SnapshotInfo => ({
  id,
  at,
  dataVersion,
  app,
  stored,
})

/** 只认得到 reads 版的程序会看不到什么，新的在前。这个程序也不认识的那几版，用升级时写进版本文件的说法 */
function lostSince(reads: number, file: VersionFile): string[] {
  const texts = new Map<number, string>()
  for (const h of file.history) if (h.older) texts.set(h.version, h.older)
  for (const m of MIGRATIONS) if (m.older) texts.set(m.version, m.older())
  return [...texts]
    .filter(([v]) => v > reads && v <= file.version)
    .sort(([a], [b]) => b - a)
    .map(([, text]) => text)
}

/** 没有能还原的备份：为什么没有 */
function noBackup(reads: number, file: VersionFile): string {
  // 那次升级记着面板版本，说明是会整份备份的版本做的：有过，但是被清掉了（或者当时没留成）
  const by = file.history.find((h) => h.version === reads + 1)
  return by?.app
    ? t('升级前的备份已经不在了（只留最近 {n} 份），数据只能留在现在的样子', { n: SNAPSHOT_KEEP })
    : t('升级到现在这版数据时，面板还不会留整份备份，没有能还原的，数据只能留在现在的样子')
}

/**
 * 只认得到 reads 版的程序用现在这份数据会怎样；认得全的返回 undefined。
 * reads 不知道（老包没写、也认不出来）时只说不确定，挑不了备份
 */
export async function dataGap(reads: number | undefined, dataDir = DATA_DIR): Promise<DataGap | undefined> {
  const file = await readDataVersion(dataDir)
  if (reads === undefined)
    return {
      current: file.version,
      lost: [],
      noBackup: t('认不出这个版本能读哪一版数据，没法挑对应的备份'),
    }
  if (reads >= file.version) return undefined
  const snap = pickSnapshot(await listSnapshots(dataDir), reads)
  return {
    current: file.version,
    reads,
    lost: lostSince(reads, file),
    ...(snap ? { backup: snapshotInfo(snap) } : { noBackup: noBackup(reads, file) }),
  }
}

const KINDS = ['config', 'projects', 'tasks']

/**
 * 这个时刻以后传的附件（每个一个目录，相对数据目录）：只有那之后的对话在用。
 * 换成旧程序之后它们不在旧程序看得到的对话里，启动时的附件清理（server/uploads.ts 的 cleanupUploads）
 * 会当成没人用的删掉，对话换回来时图就没了；所以跟着那些对话一起另存
 */
async function uploadsSince(at: string, dataDir: string) {
  const out: string[] = []
  for (const d of await readdir(path.join(dataDir, 'uploads')).catch(() => [] as string[])) {
    const rel = `uploads/${d}`
    const s = await stat(path.join(dataDir, rel)).catch(() => undefined)
    if (s && s.mtimeMs > Date.parse(at)) out.push(rel)
  }
  return out
}

/**
 * 还原一份升级前的备份，返回换下来的数据留在哪。
 * rollback：接着要换成旧程序，数据停在备份那一版，由旧程序自己接着用；
 * restore：程序不换，备份比这个程序认得的还旧时顺着迁移升上来
 */
export async function restoreSnapshot(
  id: string,
  why: 'rollback' | 'restore',
  o: { dataDir?: string; blocked?: () => string } = {},
): Promise<string> {
  const dataDir = path.resolve(o.dataDir ?? DATA_DIR)
  const snap = (await listSnapshots(dataDir)).find((s) => s.id === id)
  if (!snap) throw new ImportError(t('这份备份已经不在了，没有还原，现有的数据没有变'), 409)
  if (snap.dataVersion > DATA_VERSION || (why === 'restore' && snap.dataVersion < MIN_DATA_VERSION))
    throw new ImportError(t('这份备份的数据版本这个面板用不了，没有还原，现有的数据没有变'), 409)
  return swapData({
    dataDir,
    why,
    kinds: KINDS,
    // 程序不换的不用另存附件：这个程序清附件时知道还留着换下来的数据
    paths: why === 'rollback' ? [...snap.paths, ...(await uploadsSince(snap.at, dataDir))] : snap.paths,
    fill: (root) => unpackSnapshot(snap, root),
    blocked: o.blocked,
    after: () => adoptVersion(snap.dir, dataDir, why === 'restore'),
  })
}

/** 换上的数据是第几版就记第几版；migrate：再顺着迁移升到这个程序认得的那一版 */
async function adoptVersion(from: string, dataDir: string, migrate: boolean) {
  await copyFile(path.join(from, VERSION_FILE), path.join(dataDir, VERSION_FILE))
  if (!migrate) return
  // 给了 from 就不会再整份备份一遍：刚换上的这份本来就在备份里
  // 旧程序用过的那份（olderWriter）版本号是新的、内容有旧格式，要从旧程序认得的那一版补起
  const { failed } = await runMigrations({
    dataDir,
    from: migrateFrom(await readDataVersion(dataDir), MIN_DATA_VERSION),
  })
  if (failed) throw new Error(t('备份里的旧格式没转换成（{name}）：{error}', failed))
}

/**
 * 把以前换下来的那份（导入、退回版本、还原时留的）换回来，现在的这份再留下。
 * 复制过去、不直接挪：换到一半出错时留着的那份还在
 */
export async function restoreKept(dir: string, o: { dataDir?: string; blocked?: () => string } = {}): Promise<string> {
  const dataDir = path.resolve(o.dataDir ?? DATA_DIR)
  const kept = await keptData(dir, dataDir)
  if (!kept) throw new ImportError(t('这份数据已经不在了，没有还原，现有的数据没有变'), 409)
  const version = kept.version
  if (version === undefined || version < MIN_DATA_VERSION)
    throw new ImportError(
      t('这份数据没有记版本，或者太旧，不能直接换回来。先退出面板，再把里面的内容拷回数据目录'),
      409,
    )
  if (version > DATA_VERSION)
    throw new ImportError(
      t('这份数据是更新版本的面板写的（第 {version} 版，这个面板认得到第 {program} 版）：先把面板更新回去，再换回来', {
        version,
        program: DATA_VERSION,
      }),
      409,
    )
  const now = await swapData({
    dataDir,
    why: 'back',
    kinds: kept.mark.kinds,
    paths: kept.mark.paths.map((p) => p.rel),
    fill: async (root) => {
      for (const p of kept.mark.paths) {
        if (!p.had) continue
        await mkdir(path.dirname(path.join(root, p.rel)), { recursive: true })
        await cp(path.join(kept.dir, p.rel), path.join(root, p.rel), {
          recursive: true,
          verbatimSymlinks: true,
          preserveTimestamps: true,
        })
      }
    },
    blocked: o.blocked,
    after: () => adoptVersion(kept.dir, dataDir, true),
  })
  await dropKept(kept.dir).catch(() => {})
  return now
}
