/**
 * 面板往「面板外」写东西的唯一入口（ADR 0104）：写 CLI 自己的配置文件之前必须先说清楚是哪一种外写。
 * 种类从 CLI 定义算出来（shared/cli/outside.ts 的 outsideWrites）：定义里没有这一种就直接抛错，
 * 谁再随手加一处往 CLI 目录写的代码，跑起来第一下就会报。每次写都记一笔账（哪个文件、哪一种、什么时候），
 * 设置页的「面板动过哪些文件」和以后的清理都靠这本账。
 *
 * 用 AsyncLocalStorage 带种类，不给每个写函数加参数：一次操作（准备 API 配置、切账号）里要写好几个文件，
 * 都算在这一种名下；底层的写函数（config-write.ts）查不到种类就拒绝写。
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { getCli } from '../../shared/clis.ts'
import { allowsOutside } from '../../shared/cli/outside.ts'
import { dataPath, inDataDir, readJson, writeJsonAtomic } from '../store.ts'
import { log } from '../log.ts'

export interface OutsideEntry {
  cli: string
  what: string
  /** 第一次、最近一次写的时间（ISO） */
  first: string
  last: string
}
export type OutsideLedger = Record<string, OutsideEntry>

const LEDGER = () => dataPath('config/outside-writes.json')
const scope = new AsyncLocalStorage<{ cli: string; what: string }>()
// 模块状态：运行时，同一个文件一天只重记一次账，免得每次执行都改账本
const noted = new Map<string, number>()
const DAY_MS = 24 * 3600 * 1000

/** 在「这个 CLI 的这一种外写」名下做一件事；这个 CLI 的定义里没有这一种时抛错 */
export function outsideScope<T>(cli: string, what: string, fn: () => Promise<T>): Promise<T> {
  const def = getCli(cli)
  if (!def || !allowsOutside(def, what))
    throw new Error(`外写没有登记：${cli} 的定义里算不出「${what}」这一种（见 shared/cli/outside.ts）`)
  return scope.run({ cli, what }, fn)
}

export const readOutsideLedger = async () => ((await readJson(LEDGER())) ?? {}) as OutsideLedger

/** 底层写函数在落盘前调：没有在 outsideScope 里就拒绝；记账失败不挡这次写 */
export async function noteOutside(file: string): Promise<void> {
  // 面板自己数据目录里的不是外写（CLI 定义里 {panelDir} 开头的配置文件），不记账也不要求说明种类
  if (inDataDir(file)) return
  const s = scope.getStore()
  if (!s) throw new Error(`往面板外写文件要先说明是哪一种外写（outsideScope）：${file}`)
  const key = `${s.what}\n${file}`
  const now = Date.now()
  if (now - (noted.get(key) ?? 0) < DAY_MS) return
  noted.set(key, now)
  try {
    const ledger = await readOutsideLedger()
    const at = new Date(now).toISOString()
    ledger[file] = { cli: s.cli, what: s.what, first: ledger[file]?.first ?? at, last: at }
    await writeJsonAtomic(LEDGER(), ledger)
  } catch (e) {
    log.warn('outside', '外写记账失败', { file, error: (e as Error).message })
  }
}
