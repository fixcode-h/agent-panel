/** 全局说明里的那一段指引（shared/mounts/block.ts）：有 globalDoc 的 CLI 都有，不在 mount.pointers 里 */
import type { CliDefinition } from '../../../shared/clis.ts'
import { importedPath } from '../../../shared/mounts/block.ts'
import type { MountWrite } from '../../../shared/mounts/ledger.ts'
import { expandHome } from '../../cli/extras.ts'
import { docStrays } from '../edit/strays.ts'
import type { Want } from '../edit/writes.ts'
import { readOr } from './files.ts'
import { placePath, type PointInput } from './types.ts'

const styleOf = (def: CliDefinition) => (def.globalDocImport ? 'import' : 'pointer')

export const docWants = ({ def, block }: PointInput): Want[] =>
  block === undefined || !def.globalDoc
    ? []
    : [{ kind: 'doc', file: placePath(def.globalDoc), block, style: styleOf(def) }]

export async function docStraysOf(def: CliDefinition): Promise<MountWrite[]> {
  if (!def.globalDoc) return []
  const file = placePath(def.globalDoc)
  return docStrays(await readOr(file), file, styleOf(def))
}

/** 那一段指向哪个文件：导入写法是 @路径，文字指路是反引号里的第一个路径。认不出返回空 */
export function docTarget(def: CliDefinition, block: string): string | undefined {
  const m = def.globalDocImport ? /^@(.+)$/m.exec(block) : /^`([^`\n]+)`$/m.exec(block)
  if (!m) return undefined
  const written = m[1].trim()
  return expandHome(def.globalDocImport ? importedPath(written) : written)
}

/** 顶替全局说明的那个文件，有内容才算（空文件 CLI 照旧读原来的）：那一段写得再对，这个 Agent 也读不到 */
export async function overridingDoc(def: CliDefinition): Promise<string | undefined> {
  if (!def.globalDocOverride) return undefined
  const file = placePath(def.globalDocOverride)
  return (await readOr(file)).trim() ? file : undefined
}
