/**
 * 全局账本的文件（设计稿 4 期）：数据目录 usage/ 下按月一个 ledger-2026-12.json，结构见 shared/spend/ledger.ts。
 *
 * 用到的月份读进内存，记账只改内存，最多 2 秒写一次盘：一轮里每次模型请求都记一笔，每笔都整份重写太费。
 * 进程退出前由 server/index.ts 调 flushBook 写完；被强杀最多丢这 2 秒。
 * 读不出来分两种：内容坏了的先留档、报给用户再开新的；一时打不开的（被占用、没权限）不当成空的——
 * 当成空的下一次写就把整月盖掉，全局上限也跟着从 0 算。这时先攒在内存里，读得出来了再补进去
 */
import path from 'node:path'
import { addLedger, LedgerFile, ledgerDay, ledgerDays, ledgerMonth } from '../../shared/spend/ledger.ts'
import type { LedgerDays, LedgerRow } from '../../shared/spend/ledger.ts'
import { t } from '../../shared/i18n.ts'
import { archiveBrokenFile, DATA_DIR, onReset, readJsonDetailed, writeJsonAtomic } from '../store.ts'
import { log } from '../log.ts'
import { reportFault } from '../runtime/faults.ts'

export const USAGE_DIR = path.join(DATA_DIR, 'usage')
const fileOf = (month: string) => path.join(USAGE_DIR, `ledger-${month}.json`)
const FLUSH_MS = 2000

interface Month {
  days: LedgerDays
  dirty: boolean
}
const months = new Map<string, Promise<Month>>() // 模块状态：缓存，丢了从文件重读（没写盘的那 2 秒除外）
let held: { row: LedgerRow; day: string }[] = [] // 模块状态：排队，账本一时读不出来时攒着的
let timer: ReturnType<typeof setTimeout> | undefined // 模块状态：排队，等着写盘
let writing: Promise<void> = Promise.resolve() // 模块状态：排队，写盘一个接一个
// 导入、清空数据碰不到账本（server/data.ts 不带 usage/：清一次对话记录，这个月花的钱就归零，全局上限就管不住了），
// 所以没写盘的留着接着写，写过的重新从文件读
onReset(() => dropClean())

const fault = (e: unknown) => reportFault('file', e as Error, t('花费账本'))

async function readMonth(month: string): Promise<Month> {
  const file = fileOf(month)
  const r = await readJsonDetailed(file)
  if (r.state === 'missing') return { days: {}, dirty: false }
  let broken = r.state === 'broken' ? r.broken : undefined
  if (r.state === 'ok') {
    const p = LedgerFile.safeParse(r.value)
    if (p.success) return { days: ledgerDays(p.data), dirty: false }
    broken = await archiveBrokenFile(file, p.error.message, JSON.stringify(r.value).length)
  }
  // 挪不走就不能开新的：写下去会把用户唯一的原件盖掉
  if (!broken!.archived) throw new Error(t('{file} 的内容坏了，又挪不开（可能被别的程序占用）', { file }))
  fault(
    new Error(
      t('{month} 的账坏了，原文件留在 {backup}，从 0 重新记；这个月的全局上限也从现在重新算', {
        month,
        backup: broken!.backup,
      }),
    ),
  )
  return { days: {}, dirty: false }
}

function monthOf(month: string): Promise<Month> {
  const old = months.get(month)
  if (old) return old
  const p = readMonth(month).then((m) => {
    // 之前读不出来时攒下的，现在补进去
    const mine = held.filter((x) => ledgerMonth(x.day) === month)
    if (mine.length) {
      held = held.filter((x) => !mine.includes(x))
      for (const x of mine) put(m, x.day, x.row)
    }
    return m
  })
  months.set(month, p)
  // 没读出来的不留着：下一笔再试
  p.catch(() => {
    if (months.get(month) === p) months.delete(month)
  })
  return p
}

function put(m: Month, day: string, row: LedgerRow) {
  m.days[day] = addLedger(m.days[day], row)
  m.dirty = true
  writeSoon()
}

const writeSoon = () => {
  timer ??= setTimeout(() => void flushBook(), FLUSH_MS)
  timer.unref()
}

/** 记一笔进当天。读不出账本时不抛：先攒着，并告诉用户 */
export async function addRow(row: LedgerRow, at: Date): Promise<void> {
  const day = ledgerDay(at)
  const key = ledgerMonth(day)
  try {
    let p = monthOf(key)
    let m = await p
    // 等的工夫被 dropClean 去掉了：记进去也不会写盘，重新取
    while (months.get(key) !== p) m = await (p = monthOf(key))
    put(m, day, row)
  } catch (e) {
    held.push({ row, day })
    fault(e)
  }
}

/** 从 from 到 to（按本机日期，两头都含）的账；有一个月读不出来就抛错，不拿少了的数冒充 */
export async function daysBetween(from: Date, to: Date): Promise<LedgerDays> {
  const [first, last] = [ledgerDay(from), ledgerDay(to)]
  const out: LedgerDays = {}
  for (let d = new Date(from.getFullYear(), from.getMonth(), 1); ledgerDay(d) <= last; d.setMonth(d.getMonth() + 1)) {
    const m = await monthOf(ledgerMonth(ledgerDay(d)))
    for (const [day, rows] of Object.entries(m.days)) if (day >= first && day <= last) out[day] = rows
  }
  dropOld()
  return out
}

/** 只留当月（上限每一笔都要看它），看过的老月份不一直占着内存 */
const dropOld = () => dropClean(ledgerMonth(ledgerDay(new Date())))

/** 内存里去掉写过盘的月份（keep 那个月除外），没写盘的留着 */
function dropClean(keep = '') {
  for (const [key, p] of months)
    if (key !== keep)
      void p.then(
        (m) => {
          if (!m.dirty && months.get(key) === p) months.delete(key)
        },
        () => {
          // 没读出来的在 monthOf 里已经去掉了
        },
      )
}

/** 把没写的都写进文件；退出前、测试里调，平时由定时器调 */
export function flushBook(): Promise<void> {
  clearTimeout(timer)
  timer = undefined
  writing = writing.then(writeAll)
  return writing
}

async function writeAll() {
  // 攒着的再试一次：读得出来就补进去，一起写
  for (const key of new Set(held.map((x) => ledgerMonth(x.day)))) await monthOf(key).catch(() => undefined)
  for (const [key, p] of months) {
    const m = await p.catch(() => undefined)
    if (!m?.dirty) continue
    m.dirty = false
    try {
      await writeJsonAtomic(fileOf(key), { version: 1, days: m.days }, true)
    } catch (e) {
      // 内存里的还在，下一次接着写
      m.dirty = true
      writeSoon()
      log.warn('usage', `花费账本没写成：${(e as Error).message}`, { month: key })
      fault(e)
    }
  }
  dropOld()
}
