/** 指向的种类（注册表，ADR 0113）：CLI 定义的 mount.pointers 写了哪几种就走哪几种，不按 CLI 的名字分 */
import type { CliDefinition } from '../../../shared/clis.ts'
import type { MountWrite } from '../../../shared/mounts/ledger.ts'
import type { MountPointer } from '../../../shared/mounts/pointer-schema.ts'
import type { Want } from '../edit/writes.ts'
import { docStraysOf, docWants } from './doc.ts'
import { hookTables } from './hook-tables.ts'
import { mcpEntries } from './mcp-entries.ts'
import { pluginMarket } from './plugin-market.ts'
import { skillsLink } from './skills-link.ts'
import type { Echo, Pointer, PointInput } from './types.ts'

const POINTERS: { [K in MountPointer['kind']]: Pointer<K> } = {
  'plugin-market': pluginMarket,
  'skills-link': skillsLink,
  'mcp-entries': mcpEntries,
  'hook-tables': hookTables,
}
// 注册表按 kind 取出来的那一个只认自己那种参数，这里配好对
const of = (p: MountPointer) => POINTERS[p.kind] as unknown as Pointer<typeof p.kind>
const pointersOf = (def: CliDefinition) => def.mount?.pointers ?? []

/** 要写的每一处 */
export const wantsOf = (a: PointInput): Want[] => [
  ...docWants(a),
  ...pointersOf(a.def).flatMap((p) => of(p).wants(a, p as never)),
]

/** 文件里带着面板标记的每一处，不看账本 */
export async function straysOf(def: CliDefinition): Promise<MountWrite[]> {
  const out = await docStraysOf(def)
  for (const p of pointersOf(def)) out.push(...(await of(p).strays(def, p as never)))
  return out
}

/** CLI 跟着登记自己记下来的几处，一种指向一组：同一组里第一处写着市场在哪，凭它判断是不是我们的 */
export const echoesOf = (def: CliDefinition): Echo[][] => pointersOf(def).map((p) => of(p).echoes?.(p as never) ?? [])
