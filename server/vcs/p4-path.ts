/**
 * 文件路径和 p4 参数之间的换算（版本管理服务，ADR 0073）：p4 的参数里 @ # 后面是版本号、* 是通配符、% 是转义的开头，
 * 文件名里真有这几个字符时要写成 %40 %23 %2A %25。以前直接把本地路径拼进去：名字里带 @ 的已有文件签不出来、
 * 新文件加不进去，也没有提示。拿文件路径拼 p4 参数的地方都走这里，不各写一份。
 *
 * 只有 p4 add 反过来：它按原样的文件名找本地文件，带这几个字符时要加 -f，传转义过的会当成另一个文件（用 2025.1 的 p4d 试过）。
 * p4 回的内容里，本地路径（clientFile、path、have 的 %path%、差异头里的）是原样的，库路径（//depot/…）是转义过的
 */
import { existsSync } from 'node:fs'

/** 文件名里有 p4 要转义的字符：p4 add 要带 -f */
export const p4Special = (file: string) => /[%@#*]/.test(file)

/** 一个本地文件（或文件夹）→ p4 参数 */
export const p4Esc = (file: string) => file.replace(/[%@#*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)

/** p4 给的库路径 → 原样的名字（拿来和本地文件对、给人看） */
export const p4Unesc = (spec: string) =>
  spec.replace(/%(25|40|23|2a)/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))

/** 一个文件夹下的全部文件 */
export const p4Tree = (dir: string) => `${p4Esc(dir.replace(/[\\/]+$/, ''))}/...`

/**
 * 可能已经是 p4 写法的（Agent 从 p4 输出里抄来的库路径、带通配的）：通配和转好的留着，只补没转的。
 * 确定是本地文件名时用 p4Esc，那个不猜
 */
export const p4Pattern = (spec: string) =>
  spec
    .replace(/%(?!25|40|23|2a)/gi, '%25')
    .replaceAll('@', '%40')
    .replaceAll('#', '%23')

/** 调用方自己转义过的还原成本地路径：UE 插件 2026-12 那版是转好了再传进来的，再转一遍就成了另一个文件 */
export function p4LocalFile(file: string) {
  const raw = p4Unesc(file)
  return raw !== file && !existsSync(file) && existsSync(raw) ? raw : file
}
