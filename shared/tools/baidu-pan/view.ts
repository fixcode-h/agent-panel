/** 文件列表怎么摆：按名字筛、按哪一栏排。文件夹总在前面，名字按人的习惯排（第 2 章在第 10 章前面） */
import type { PanFile, PanJob } from './schema.ts'

export const PAN_SORTS = ['name', 'size', 'mtime'] as const
export type PanSortKey = (typeof PAN_SORTS)[number]
export interface PanSort {
  key: PanSortKey
  desc: boolean
}

const byName = new Intl.Collator('zh-Hans-CN', { numeric: true, sensitivity: 'base' }).compare

export function arrange(items: readonly PanFile[], query: string, sort: PanSort): PanFile[] {
  const q = query.trim().toLowerCase()
  const sign = sort.desc ? -1 : 1
  return items
    .filter((f) => !q || f.name.toLowerCase().includes(q))
    .sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
      const d = sort.key === 'name' ? 0 : (a[sort.key] ?? 0) - (b[sort.key] ?? 0)
      return (d || byName(a.name, b.name)) * sign
    })
}

/** 点了同一栏就反过来排；换一栏时名字从 A 起，大小和时间先看大的、新的 */
export const nextSort = (now: PanSort, key: PanSortKey): PanSort =>
  now.key === key ? { key, desc: !now.desc } : { key, desc: key !== 'name' }

/** 这个任务画成文件夹还是文件：几项合在一起、或者下的就是文件夹 */
export const isBundle = (j: Pick<PanJob, 'files'>) => j.files.length > 1 || !!j.files[0]?.isDir

/** 从下载记录里找出最近打开过的分享，同一个分享只留最新一次 */
export function recentShares(jobs: readonly PanJob[], max = 6) {
  const seen = new Map<string, { url: string; pwd: string; title: string; dir: boolean; at: number }>()
  for (const j of [...jobs].sort((a, b) => b.createdAt - a.createdAt))
    if (j.share && !seen.has(j.share.url))
      seen.set(j.share.url, { url: j.share.url, pwd: j.share.pwd, title: j.title, dir: isBundle(j), at: j.createdAt })
  return [...seen.values()].slice(0, max)
}
