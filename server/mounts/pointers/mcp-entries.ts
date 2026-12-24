/**
 * 每个 MCP 服务往 CLI 自己的配置（定义里的 mcpStore）里写一条。TOML 的一条是一张表，
 * 上面带一行注释说明是面板写的：用户打开文件看得懂，账本丢了也靠它认出来
 */
import type { CliDefinition } from '../../../shared/clis.ts'
import type { McpServer } from '../../../shared/library.ts'
import { mcpServerObject, tomlKey } from '../../../shared/mcp-library/inject.ts'
import { tomlBlock } from '../../../shared/mcp-library/manual.ts'
import { MOUNT_MARK } from '../edit/mark.ts'
import { jsonAt } from '../edit/json.ts'
import { entryStrays, taggedEntry } from '../edit/strays.ts'
import { markedTables, tablePath } from '../edit/toml.ts'
import type { Want } from '../edit/writes.ts'
import { readOr } from './files.ts'
import { placePath, type Pointer, type PointerOf } from './types.ts'

type Store = NonNullable<CliDefinition['mcpStore']>
type P = PointerOf<'mcp-entries'>

const tableOf = (s: Store, name: string) => `${s.key}.${tomlKey(name)}`

function wantOf(s: Store, sv: McpServer, p: P): Want {
  const file = placePath(s.file)
  const more = { ...p.fields, ...(sv.transport === 'stdio' && p.stdioFields) }
  if (s.format === 'toml')
    return { kind: 'toml-table', file, table: tableOf(s, sv.name), text: `${MOUNT_MARK}\n${tomlBlock(sv, s, more)}` }
  return { kind: 'json-key', file, path: [s.key, sv.name], value: { ...mcpServerObject(sv, s), ...more } }
}

/**
 * 这一处已经有东西、账上又没有时：是不是面板写的（可以接手），不是就不能碰。TOML 只认说明注释：
 * 用户照「手动安装」自己粘的也带插件标记，没有那行注释；JSON 写不了注释，只能看标记
 */
export function panelEntry(text: string, w: Want): boolean {
  if (w.kind === 'toml-table')
    return markedTables(text, MOUNT_MARK).some((t) => tablePath(t).join('\n') === tablePath(w.table).join('\n'))
  return w.kind === 'json-key' && taggedEntry(jsonAt(text, w.path))
}

export const mcpEntries: Pointer<'mcp-entries'> = {
  wants: ({ def, servers }, p) => (def.mcpStore ? servers.map((sv) => wantOf(def.mcpStore!, sv, p)) : []),
  async strays({ mcpStore: s }) {
    if (!s) return []
    const file = placePath(s.file)
    return entryStrays(await readOr(file), file, s)
  },
}
