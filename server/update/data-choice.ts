/**
 * 换成另一个版本的程序之前，看它读不读得全现在的数据。
 * 以前退回、装旧版本都只换程序：旧程序遇到升级过的数据照常跑，页面上少了一部分对话，用户不知道为什么
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { DataGap } from '../../shared/data.ts'
import { compareVersions, type DataChoice } from '../../shared/version.ts'
import { lockData, revertSwap } from '../backup/import.ts'
import { dataGap, restoreSnapshot } from '../backup/restore.ts'
import { MIN_DATA_VERSION } from '../migrations/index.ts'
import { markOlderWriter } from '../migrations/version-file.ts'
import { currentVersion } from '../paths/app.ts'

/**
 * 一个包认得到第几版数据：出包时写在 package.json 的 dataVersion（2026-12-23 起）。更早的包没写，
 * 但 server.mjs 不压缩、带着每个迁移的登记（`version: 23, name: "task-grants"`），取最大的就是（v0.29.60、256、296 实测都对）。
 * 两样都没有的认不出来
 */
export async function packageDataVersion(dir: string): Promise<number | undefined> {
  const pkg = await readFile(path.join(dir, 'package.json'), 'utf8').then(
    (s) => JSON.parse(s) as { dataVersion?: unknown },
    () => undefined,
  )
  if (typeof pkg?.dataVersion === 'number') return pkg.dataVersion
  const code = await readFile(path.join(dir, 'server.mjs'), 'utf8').catch(() => '')
  const versions = [...code.matchAll(/\bversion: (\d+),\s*name: "[a-z0-9-]+",\s*(?:async )?run\b/g)]
  return versions.length ? Math.max(...versions.map((m) => Number(m[1]))) : undefined
}

/** 换成 src 里的这个版本，数据会缺什么；读得全的返回 undefined。认不出来的只有比现在旧才算不确定 */
export async function packageGap(src: string, version: string): Promise<DataGap | undefined> {
  const reads = await packageDataVersion(src)
  if (reads === undefined && compareVersions(version, currentVersion()) >= 0) return undefined
  return dataGap(reads)
}

/**
 * 按用户选的处理数据，返回「程序没换成时把数据也换回来」的做法。
 * 要在换程序之前做：做完这步面板就退出的话，起来的还是现在的程序，它会把旧数据再升一次；反过来就是旧程序对着新数据
 */
export async function switchData(
  gap: DataGap | undefined,
  choice: DataChoice | undefined,
  blocked: () => string,
): Promise<() => Promise<void>> {
  if (!gap) return async () => {}
  if (choice === 'restore') {
    if (!gap.backup) throw new Error(gap.noBackup)
    const id = gap.backup.id
    const dir = await lockData(() => restoreSnapshot(id, 'rollback', { blocked }))
    return () => revertSwap(dir)
  }
  // 数据留在现在的样子：旧程序接下来写的是旧格式，升级回来时从它认得的那一版起重跑迁移
  await markOlderWriter(gap.reads ?? MIN_DATA_VERSION)
  return async () => {}
}
