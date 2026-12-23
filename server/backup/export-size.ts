/**
 * 导出的备份是一整个 JSON 字符串，V8 一个字符串最多约 5 亿字符：数据大了以前直接抛「Invalid string length」，
 * 用户看不懂也不知道怎么办。先按文件大小算出成品多长，装不下就说清楚该怎么备份，不白读一遍几百 MB
 */
import { constants } from 'node:buffer'
import { DATA_KINDS, type DataKind } from '../../shared/data.ts'
import { t } from '../../shared/i18n.ts'
import { formatBytes } from '../../shared/memory.ts'

/** 给文件头、跳过名单这些留的余量 */
const SPARE = 64 * 1024
export const MAX_BACKUP_CHARS = constants.MAX_STRING_LENGTH - SPARE

type KindFiles = { kind: DataKind; files: { rel: string; size: number }[] }

/** 装进备份后占多少字符：base64 是 3 字节变 4 个字符，加上路径和引号、冒号、逗号 */
const chars = (f: { rel: string; size: number }) => JSON.stringify(f.rel).length + 4 + Math.ceil(f.size / 3) * 4

/** 这几类装不进一个备份文件时，返回给用户看的说明；装得下是空串 */
export function exportTooBig(list: KindFiles[], dir: string, max = MAX_BACKUP_CHARS) {
  let total = 0
  for (const k of list) for (const f of k.files) total += chars(f)
  return total > max ? tooBigText(list, dir, max) : ''
}

/** 说清多大、装得下多少、怎么办；算大小时没超、真拼起来才超的（期间文件又写大了）也用这一句 */
export function tooBigText(list: KindFiles[], dir: string, max = MAX_BACKUP_CHARS) {
  const label = (k: DataKind) => DATA_KINDS.find((x) => x.id === k)!.label
  const kinds = list
    .map((k) => ({ label: label(k.kind), bytes: k.files.reduce((n, f) => n + f.size, 0) }))
    .sort((a, b) => b.bytes - a.bytes)
  const p = { max: formatBytes((max * 3) / 4), dir }
  if (kinds.length === 1)
    return t('{kind}有 {size}，一个备份文件最多装 {max}，装不下。请退出面板后直接复制整个数据目录：{dir}', {
      ...p,
      kind: kinds[0].label,
      size: formatBytes(kinds[0].bytes),
    })
  return t(
    '选的数据一共 {size}（{kinds}），一个备份文件最多装 {max}。请分几次导出，每次少选几类；单独一类就超过的，退出面板后直接复制整个数据目录：{dir}',
    {
      ...p,
      size: formatBytes(kinds.reduce((n, k) => n + k.bytes, 0)),
      kinds: kinds.map((k) => `${k.label} ${formatBytes(k.bytes)}`).join(t('、')),
    },
  )
}

/** 是不是「字符串太长」：单个文件转 base64、整份拼成 JSON 都可能抛 */
export const isTooLong = (e: unknown) =>
  (e instanceof RangeError && /string length/i.test(e.message)) ||
  (e as NodeJS.ErrnoException)?.code === 'ERR_STRING_TOO_LONG'
