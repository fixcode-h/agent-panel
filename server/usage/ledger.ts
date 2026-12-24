/**
 * 全局账本：谁花了钱都往这里记一笔，用量页和全局上限从这里取（结构和为什么要单独一份见 shared/spend/ledger.ts）。
 * 文件的读写在 ./book.ts，上限的核对在 ./cap.ts，别处只用这个文件的两个函数
 */
import type { LedgerDays, LedgerRow } from '../../shared/spend/ledger.ts'
import { addRow, daysBetween } from './book.ts'
import { checkSpend } from './cap.ts'

/**
 * 记一笔（各行怎么填见 SpendLine）。不会抛错：记不上的攒着并告诉用户，不能因为记账让对话停下。
 * 走供应商的记完核一次全局上限，跨过提醒线、到上限在那边处理
 */
export async function noteSpend(row: LedgerRow, at: Date = new Date()): Promise<void> {
  await addRow(row, at)
  if (row.api) await checkSpend(at)
}

/** 这段时间的账（按本机日期，from、to 都含）；有一个月读不出来就抛错 */
export const ledgerFor = (from: Date, to: Date): Promise<LedgerDays> => daysBetween(from, to)
