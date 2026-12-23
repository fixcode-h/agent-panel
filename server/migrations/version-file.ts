/**
 * 数据目录里的 data-version.json：数据现在是第几版、哪次升级在什么时候由哪个面板版本做的。
 * 单独一个文件：升级前的备份（server/backup/snapshot.ts）和迁移互相要用，放一起会循环引用
 */
import path from 'node:path'
import { DATA_DIR, readJson, writeJsonAtomic } from '../store.ts'

export const VERSION_FILE = 'data-version.json'

export interface VersionEntry {
  version: number
  name: string
  at: string
  /** 做这次升级的面板版本；2026-12-23 以前的没有（那时也没有整份备份） */
  app?: string
  /** 比这一版旧的程序看不到什么。写在数据里：旧程序自己不认识这一版，靠它告诉用户（页面顶部的提示） */
  older?: string
}

export interface VersionFile {
  version: number
  history: VersionEntry[]
  /**
   * 只认得到这一版的旧程序用过这份数据（没还原备份就退回了旧版本）：它写的还是旧格式，
   * 升级回来时从这里起把迁移再跑一遍（迁移都是幂等的），否则那段时间写的旧格式再也没人转换
   */
  olderWriter?: number
}

export async function readDataVersion(dataDir = DATA_DIR): Promise<VersionFile & { missing?: boolean }> {
  const raw = (await readJson(path.join(dataDir, VERSION_FILE))) as Partial<VersionFile> | undefined
  // 没有这个文件：早于版本号的安装（或者新装），记成 0；新装由 runMigrations 按 hasUserData 认出来
  const version = typeof raw?.version === 'number' && raw.version >= 0 ? Math.floor(raw.version) : 0
  return {
    version,
    history: Array.isArray(raw?.history) ? raw.history : [],
    ...(typeof raw?.olderWriter === 'number' ? { olderWriter: raw.olderWriter } : {}),
    ...(raw ? {} : { missing: true }),
  }
}

export const writeDataVersion = (dataDir: string, file: VersionFile) =>
  writeJsonAtomic(path.join(dataDir, VERSION_FILE), file)

/** 记下「只认得到 reads 版的旧程序要用（或正在用）这份数据」；已经记着更旧的不改。返回撤回的做法（旧程序没换成时） */
export async function markOlderWriter(reads: number, dataDir = DATA_DIR): Promise<() => Promise<void>> {
  const { missing, ...file } = await readDataVersion(dataDir)
  if (missing || reads >= file.version || (file.olderWriter ?? Infinity) <= reads) return async () => {}
  await writeDataVersion(dataDir, { ...file, olderWriter: reads })
  return () => writeDataVersion(dataDir, file)
}

/** 要把迁移补完得从哪一版起：旧程序用过的（见 olderWriter）从它认得的那一版起，最早到 oldest */
export const migrateFrom = (file: VersionFile, oldest: number) =>
  Math.min(file.version, Math.max(file.olderWriter ?? file.version, oldest))
