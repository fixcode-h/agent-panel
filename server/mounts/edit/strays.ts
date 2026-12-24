/**
 * 账本丢了、或者是别的数据目录写的：从文件内容里认出面板写的那几处（ADR 0113），认出来的按账的样子返回，撤法和有账时一样。
 * 都是给原文、回结果，读不通的当没有（认不出来，也就不会去动它）。服务端和清理脚本用同一份
 */
import { findMountBlock, type MountStyle } from '../../../shared/mounts/block.ts'
import { MOUNT_NAME } from '../../../shared/mounts/name.ts'
import type { MountWrite } from '../../../shared/mounts/ledger.ts'
import type { MountPointer } from '../../../shared/mounts/pointer-schema.ts'
import { PLUGIN_ENTRY_ENV } from '../../../shared/mcp-library/plugin-entry.ts'
import { MOUNT_FILES } from '../../../shared/external/files.ts'
import { jsonAt } from './json.ts'
import { MOUNT_MARK } from './mark.ts'
import { markedTables, tablePath } from './toml.ts'
import { tomlItemsLike, type TomlTrust } from './toml-items.ts'
import { blockHash } from './writes.ts'

type Market = Pick<
  Extract<MountPointer, { kind: 'plugin-market' }>,
  'marketsKey' | 'pluginsKey' | 'allowPath' | 'allowRule'
>
type HookTables = Pick<Extract<MountPointer, { kind: 'hook-tables' }>, 'table' | 'events' | 'trust'>
export interface EntryStore {
  format: 'json' | 'toml'
  key: string
}

/** 插件在这个市场里的完整名字 */
export const PLUGIN_ID = `${MOUNT_NAME}@${MOUNT_NAME}`
export const fillMarket = (s: string, server = '') =>
  s
    .replaceAll('{plugin}', MOUNT_NAME)
    .replaceAll('{market}', MOUNT_NAME)
    .replaceAll('{server}', () => server)

/** 登记里写的市场目录；不是目录市场的为空 */
export function marketDir(value: unknown): string | undefined {
  const dir = (value as { source?: { path?: unknown } } | undefined)?.source?.path
  return typeof dir === 'string' ? dir : undefined
}

/** 条目的环境变量里有插件标记：面板写的（旧的「一键接入」也有） */
export const taggedEntry = (v: unknown) =>
  !!(v as { env?: Record<string, unknown> } | undefined)?.env?.[PLUGIN_ENTRY_ENV]

export function docStrays(text: string, file: string, style: MountStyle): MountWrite[] {
  const block = findMountBlock(text)
  return block === undefined ? [] : [{ kind: 'doc', file, hash: blockHash(block), style }]
}

/** 市场名和插件名都是面板专用的，凭名字认；上级要是只剩空壳，也是当初一起建的 */
export function marketStrays(text: string, file: string, p: Market): MountWrite[] {
  const at = (path: string[]) => {
    try {
      return jsonAt(text, path)
    } catch {
      return undefined
    }
  }
  const [head, tail] = fillMarket(p.allowRule, '\n').split('\n')
  const allow = at(p.allowPath)
  const rules = (Array.isArray(allow) ? allow : []).filter(
    (x): x is string => typeof x === 'string' && x.length > head.length && x.startsWith(head) && x.endsWith(tail),
  )
  const keys = [
    [p.marketsKey, MOUNT_NAME],
    [p.pluginsKey, PLUGIN_ID],
  ]
  return [
    ...keys.flatMap((path): MountWrite[] => {
      const value = at(path)
      return value === undefined ? [] : [{ kind: 'json-key', file, path, value, made: [[path[0]]], blank: [] }]
    }),
    ...rules.map((value): MountWrite => {
      const made = p.allowPath.map((_, i) => p.allowPath.slice(0, i + 1))
      return { kind: 'json-item', file, path: p.allowPath, value, made, blank: [] }
    }),
  ]
}

/** TOML 里带说明注释的表、JSON 里带插件标记的条目 */
export function entryStrays(text: string, file: string, s: EntryStore): MountWrite[] {
  try {
    if (s.format === 'toml')
      return markedTables(text, MOUNT_MARK)
        .filter((t) => tablePath(t)[0] === s.key)
        .map((table) => ({ kind: 'toml-table', file, table, text: MOUNT_MARK, pad: 1 }))
    const all = (jsonAt(text, [s.key]) ?? {}) as Record<string, unknown>
    return Object.entries(all).flatMap(([name, value]): MountWrite[] =>
      taggedEntry(value) ? [{ kind: 'json-key', file, path: [s.key, name], value, made: [[s.key]], blank: [] }] : [],
    )
  } catch {
    return []
  }
}

/** 钩子在这个 CLI 里要写的每个事件：同一件事分成几个原生事件的都算 */
export const nativeEvents = (e: { name: string; also?: string[] }) => [e.name, ...(e.also ?? [])]

/** 用户信任这个事件的钩子以后 CLI 记在哪；files 是配置文件的几种写法（./read.ts 的 namesOf）。不用信任的为空 */
export function trustOf(p: HookTables, event: string, files: readonly string[]): { trust?: TomlTrust } {
  if (!p.trust) return {}
  const { table, key } = p.trust
  const snake = event.replace(/(?<=[a-z])(?=[A-Z])/g, '_').toLowerCase()
  const keys = files.map((f) => key.replaceAll('{file}', () => f).replaceAll('{event}', snake))
  return { trust: { table, keys } }
}

/** 命令起的是挂载目录里的钩子程序：哪个数据目录的都认，那一段路径别处不会有 */
const ourHook = (command: string) => command.includes(`/mount/${MOUNT_FILES.hook}" --agent `)

/** TOML 里的钩子不靠说明注释认（用户可能删掉那一行），只认命令 */
export function hookStrays(text: string, files: readonly string[], p: HookTables): MountWrite[] {
  try {
    return Object.values(p.events)
      .flatMap(nativeEvents)
      .flatMap((event) => {
        const table = `${p.table}.${event}`
        return tomlItemsLike(text, table, MOUNT_MARK, ourHook).map((body): MountWrite => ({
          kind: 'toml-items',
          file: files[0],
          table,
          text: body,
          pad: 1,
          ...trustOf(p, event, files),
        }))
      })
  } catch {
    return []
  }
}
