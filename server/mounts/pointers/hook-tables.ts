/**
 * 自动保护的钩子写进 TOML 配置末尾，一个事件一组 [[hooks.PreToolUse]]（ADR 0115）。只往后加：
 * 用户自己的钩子排在前面，插到前面会让它们的序号往后挪，CLI 就要他重新信任一遍
 */
import type { CliDefinition } from '../../../shared/clis.ts'
import { tomlValue } from '../../../shared/mcp-library/inject.ts'
import { guardHooks, type GuardHook } from '../dir/guard-hooks.ts'
import { FileError } from '../edit/errors.ts'
import { MOUNT_MARK } from '../edit/mark.ts'
import { namesOf } from '../edit/read.ts'
import { hookStrays, trustOf } from '../edit/strays.ts'
import { appendTomlItem } from '../edit/toml-items.ts'
import type { TextWant } from '../edit/writes.ts'
import { readOr } from './files.ts'
import { placePath, type Pointer } from './types.ts'

const block = (table: string, h: GuardHook) =>
  [
    MOUNT_MARK,
    `[[${table}]]`,
    ...(h.matcher ? [`matcher = ${tomlValue(h.matcher)}`] : []),
    '',
    `[[${table}.hooks]]`,
    'type = "command"',
    `command = ${tomlValue(h.command)}`,
    `timeout = ${h.timeout}`,
  ].join('\n')

/**
 * 用户把钩子写成了行内的（`hooks = {…}`、`Stop = […]`），接不上去。先问一声，只把自动保护标成用不了：
 * 等写的时候才发现，约定、技能、工具跟着一起挂不上；早就挂着的升级以后每次后台刷新都失败
 */
export async function hooksInline(def: CliDefinition): Promise<boolean> {
  for (const p of def.mount?.pointers ?? []) {
    if (p.kind !== 'hook-tables') continue
    const text = await readOr(placePath(p.file))
    for (const { name } of Object.values(p.events))
      try {
        appendTomlItem(text, `${p.table}.${name}`, `[[${p.table}.${name}]]`)
      } catch (e) {
        // 整个文件读不通的不算：那是另一回事，写的时候会说
        if (e instanceof FileError && e.code === 'inline') return true
      }
  }
  return false
}

export const hookTables: Pointer<'hook-tables'> = {
  wants({ def, guards }, p) {
    if (!guards) return []
    const file = placePath(p.file)
    const files = namesOf(file)
    return guardHooks(def, p.events).map((h): TextWant => {
      const table = `${p.table}.${h.event}`
      return { kind: 'toml-items', file, table, text: block(table, h), ...trustOf(p, h.event, files) }
    })
  },
  async strays(_def, p) {
    const file = placePath(p.file)
    return hookStrays(await readOr(file), namesOf(file), p)
  },
}
