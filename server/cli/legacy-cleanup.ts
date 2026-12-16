/**
 * ADR 0104 四期的一次性清理：以前只能写进 CLI 自己配置的两样，现在改成启动时带了，旧版本写进去的清一次。
 * 由 server/skills/sync.ts 交给 runOutsideCleanup（每步只跑一次、结果记进报告，界面提示一次）。
 * 只清认得出是面板写的：提供方看密钥是不是面板的环境变量引用，MCP 条目看是不是和面板库里的同名且内容一样。
 */
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { isLegacyPanelKey } from '../../shared/accounts.ts'
import { CLIS } from '../../shared/clis.ts'
import type { CleanupItem } from '../../shared/cli/outside-cleanup.ts'
import { sameServer } from '../../shared/mcp-library/inject.ts'
import { prepareAuth } from '../accounts.ts'
import { loadProjectMcp } from '../mcp-library/file.ts'
import { dropServer, readServers } from '../mcp-store.ts'
import { writeCliConfigJson } from './config-write.ts'
import { expandHome } from './extras.ts'
import { outsideScope } from './outside.ts'

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v)
const readObj = async (file: string) => {
  try {
    const v = JSON.parse(await readFile(file, 'utf8'))
    return isObj(v) ? v : undefined
  } catch {
    // 读不出来（不存在、手写坏了）就不动它
    return undefined
  }
}
const tableAt = (root: Record<string, any>, at: string) => {
  let cur: unknown = root
  for (const part of at.split('.')) cur = isObj(cur) ? cur[part] : undefined
  return isObj(cur) ? cur : undefined
}

/**
 * 自定义 API 的提供方（auth.api.legacy，Pi）：先按现在的设置把面板目录里那份写好（升级后第一次启动还没有），
 * 再把 CLI 配置里密钥是面板变量引用的提供方删掉，按模型存的默认强度表里这些提供方的键跟着删
 */
export async function cleanLegacyApiProviders(): Promise<CleanupItem[]> {
  const items: CleanupItem[] = []
  for (const def of CLIS) {
    const spec = def.auth?.api?.legacy
    if (!spec) continue
    await prepareAuth(def.id)
    const file = expandHome(spec.file)
    const root = existsSync(file) ? await readObj(file) : undefined
    const table = root && tableAt(root, spec.at)
    if (!root || !table) continue
    const mine = Object.keys(table).filter((k) => isObj(table[k]) && isLegacyPanelKey(table[k][spec.apiKey]))
    if (!mine.length) continue
    for (const k of mine) delete table[k]
    await outsideScope(def.id, 'api-config', async () => {
      await writeCliConfigJson(file, root)
      const effortFile = spec.effortFile && expandHome(spec.effortFile)
      const efforts = effortFile && existsSync(effortFile) ? await readObj(effortFile) : undefined
      const levels = efforts && tableAt(efforts, spec.effortAt)
      if (!effortFile || !efforts || !levels) return
      const drop = Object.keys(levels).filter((k) => mine.some((p) => k.startsWith(`${p}/`)))
      if (!drop.length) return
      for (const k of drop) delete levels[k]
      await writeCliConfigJson(effortFile, efforts)
    })
    items.push({ kind: 'api-provider', path: file, result: 'removed', count: mine.length })
  }
  return items
}

/**
 * MCP 库的条目（mcpStore.inject.fallbackCleanup，Pi）：以前这个 CLI 不能在启动时带，面板把条目写进了它的配置；
 * 现在每轮都带，配置里和库里同名且内容一样的那份是面板写的，删掉。内容不一样的是用户自己改过或自己配的，不动
 */
export async function cleanFallbackMcpCopies(): Promise<CleanupItem[]> {
  const items: CleanupItem[] = []
  const lib = Object.values(await loadProjectMcp())
  for (const def of CLIS) {
    if (!def.mcpStore?.inject?.fallbackCleanup) continue
    const d = def as typeof def & { mcpStore: NonNullable<typeof def.mcpStore> }
    const cur = await readServers(d).catch(() => ({}) as Awaited<ReturnType<typeof readServers>>)
    const mine = lib.filter((e) => cur[e.server.name] && sameServer(cur[e.server.name], e.server))
    for (const e of mine) await dropServer(d, e.server.name)
    if (mine.length)
      items.push({ kind: 'mcp-copy', path: expandHome(d.mcpStore.file), result: 'removed', count: mine.length })
  }
  return items
}
