/**
 * 面板自己更新、重启时把 frpc 接回去（用户 2026-12-23 同意的例外，ADR 0102）。
 *
 * 人在外面经这条映射远程着这台电脑、在远程桌面里点「更新」，frpc 跟着面板停，新面板又不默认连，
 * 远程就此断掉、再也连不上。所以重启之前 frpc 开着就留一个标记，新进程看到就连一次。
 * 标记只用一次、只管一小会儿：重启没成、过了很久才打开的，照平时的规矩不自己连。
 */
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { log } from '../../log.ts'
import { readJson, writeJsonAtomic } from '../../store.ts'
import { FRP_DIR } from './store.ts'

const FILE = path.join(FRP_DIR, 'resume-after-restart.json')
const FRESH_MS = 15 * 60_000

/** 面板要重启了；on 是 frpc 现在开没开着。写不进去不挡重启 */
export async function markResume(on: boolean) {
  if (!on) return
  await writeJsonAtomic(FILE, { at: Date.now() }).catch((e: Error) =>
    log.warn('frp', '没记下重启后要接着连', { error: e.message }),
  )
}

/** 新进程启动时：刚才是不是连着的。看过就删，不管连不连 */
export async function takeResume() {
  const mark = (await readJson(FILE).catch(() => undefined)) as { at?: unknown } | undefined
  await rm(FILE, { force: true }).catch((e: Error) => log.warn('frp', '重启后接着连的标记没删掉', { error: e.message }))
  const age = Date.now() - (typeof mark?.at === 'number' ? mark.at : 0)
  // 比现在还晚的也不算：改过系统时间
  return age >= 0 && age < FRESH_MS
}
