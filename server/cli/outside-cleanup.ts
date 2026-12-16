/**
 * 一次性清掉旧版本放在面板外的东西，并记一份报告（ADR 0104 的迁移）。
 * 不放进 server/migrations：那里只管数据目录、在读任何数据之前跑；这里要读设置和 CLI 定义、动的是 CLI 的目录，
 * 所以在启动后的技能同步里跑（server/skills/sync.ts），每一步做完在报告文件里记一笔，之后不再跑。
 * 只清面板记过账、或一眼认得出是面板放的东西；用户改过的留着或进回收站，都写进报告。
 */
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { CLIS } from '../../shared/clis.ts'
import type { CleanupItem } from '../../shared/cli/outside-cleanup.ts'
import { log } from '../log.ts'
import { dataPath, readJson, writeJsonAtomic } from '../store.ts'
import { writeCliConfigText } from './config-write.ts'
import { expandHome } from './extras.ts'
import { outsideScope } from './outside.ts'

interface Report {
  /** 还没给用户看过的 */
  items: CleanupItem[]
  /** 做完的步骤 */
  done: string[]
}

const FILE = () => dataPath('config/outside-cleanup.json')
const load = async (): Promise<Report> => {
  const r = (await readJson(FILE())) as Partial<Report> | undefined
  return { items: r?.items ?? [], done: r?.done ?? [] }
}

/** 往报告里加几条（别的清理逻辑清了东西也记到这里，界面一起提示） */
export async function noteCleanup(items: CleanupItem[]) {
  if (!items.length) return
  const r = await load()
  await writeJsonAtomic(FILE(), { ...r, items: [...r.items, ...items] })
}

/** 还没给用户看过的清理结果 */
export const cleanupReport = async () => (await load()).items

/** 用户看过了：清掉，不再提示 */
export async function cleanupSeen() {
  const r = await load()
  if (r.items.length) await writeJsonAtomic(FILE(), { ...r, items: [] })
}

/**
 * 从 TOML 文本里删掉 [<table>."<键>"] 这种小节里键以 prefix 开头、内容只有 trusted_hash 的那些。
 * 返回新文本和删了几节；小节里还有别的键的不动（不是面板写的样子）
 */
export function dropTrustSections(text: string, table: string, prefix: string): { text: string; dropped: number } {
  const lines = text.split(/\r?\n/)
  const head = new RegExp(`^\\[${table.replace(/\./g, '\\.')}\\."((?:[^"\\\\]|\\\\.)*)"\\]\\s*$`)
  const out: string[] = []
  let dropped = 0
  for (let i = 0; i < lines.length;) {
    const m = head.exec(lines[i])
    let end = i + 1
    while (end < lines.length && !/^\s*\[/.test(lines[end])) end++
    const body = lines.slice(i + 1, end).filter((l) => l.trim())
    if (m && m[1].startsWith(prefix) && body.every((l) => /^trusted_hash\s*=/.test(l.trim()))) {
      // 小节后面跟着的空行算在这一节里（end 是下一个小节的开头），一起去掉，前面的空行留给上一节
      dropped++
      i = end
      continue
    }
    out.push(...lines.slice(i, m ? end : i + 1))
    i = m ? end : i + 1
  }
  if (!dropped) return { text, dropped }
  return { text: out.join('\n').trimEnd() + '\n', dropped }
}

/** 钩子信任：以前写进 CLI 配置的那几条（现在随启动参数带，见 exec/rpc/hook-trust.ts） */
async function cleanHookTrust(): Promise<CleanupItem[]> {
  const items: CleanupItem[] = []
  for (const def of CLIS) {
    const c = def.hooks?.trustArgs?.cleanup
    if (!c) continue
    const file = expandHome(c.file)
    if (!existsSync(file)) continue
    const r = dropTrustSections(await readFile(file, 'utf8'), c.table, c.keyPrefix)
    if (!r.dropped) continue
    await outsideScope(def.id, 'hook-trust', () => writeCliConfigText(file, r.text))
    items.push({ kind: 'hook-trust', path: file, result: 'removed', count: r.dropped })
  }
  return items
}

/**
 * 跑还没跑过的清理步骤。docs 由调用方给（部署模块自己知道怎么认它写过的全局说明），这里只管「每步只跑一次」和记报告。
 * 某一步出错只记日志、不标成做完，下次启动再试
 */
export async function runOutsideCleanup(steps: Record<string, () => Promise<CleanupItem[]>> = {}) {
  const all: Record<string, () => Promise<CleanupItem[]>> = { 'hook-trust-1': cleanHookTrust, ...steps }
  for (const [id, step] of Object.entries(all)) {
    if ((await load()).done.includes(id)) continue
    try {
      const items = await step()
      const r = await load()
      await writeJsonAtomic(FILE(), { items: [...r.items, ...items], done: [...r.done, id] })
      if (items.length) log.info('outside', `清掉了旧版本放在面板外的东西（${id}）`, { items })
    } catch (e) {
      log.warn('outside', `清理旧版本放在面板外的东西失败（${id}）`, { error: (e as Error).message })
    }
  }
}
