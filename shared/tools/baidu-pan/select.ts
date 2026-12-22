/**
 * 分享内容的勾选：能进子目录分别勾，勾了文件夹就等于勾了里面全部。
 * 交给百度的是一串文件 id，文件夹和它里面的文件不能同时给（会转存两份），所以在这里保证不重叠。
 */
import type { PanFile } from './schema.ts'

/** 认同一项用百度的编号，没给编号时用路径：都是空编号的话，勾一个会显示成全勾上 */
export const keyOf = (f: PanFile) => f.fsid || f.path

const inside = (p: string, dir: string) => p.startsWith(dir.endsWith('/') ? dir : `${dir}/`)

/** 这一项已经跟着某个勾上的上级文件夹一起选了 */
export const coveredBy = (sel: readonly PanFile[], item: PanFile) =>
  sel.find((s) => s.isDir && keyOf(s) !== keyOf(item) && inside(item.path, s.path))

export const isPicked = (sel: readonly PanFile[], item: PanFile) =>
  sel.some((s) => keyOf(s) === keyOf(item)) || !!coveredBy(sel, item)

/** 勾上或去掉一项；勾文件夹时去掉它里面单独勾过的 */
export function togglePick(sel: readonly PanFile[], item: PanFile, on: boolean): PanFile[] {
  const rest = sel.filter((s) => keyOf(s) !== keyOf(item))
  if (!on) return rest
  if (coveredBy(rest, item)) return rest
  return [...rest.filter((s) => !(item.isDir && inside(s.path, item.path))), item]
}

/** 选中的文件总大小；有文件夹时百度不给里面的大小，返回 partial */
export function pickedSize(sel: readonly PanFile[]) {
  return {
    size: sel.reduce((n, s) => n + (s.isDir ? 0 : s.size), 0),
    partial: sel.some((s) => s.isDir),
  }
}
