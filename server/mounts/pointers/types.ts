import type { CliDefinition } from '../../../shared/clis.ts'
import type { McpServer } from '../../../shared/library.ts'
import type { MountWrite } from '../../../shared/mounts/ledger.ts'
import type { MountPointer } from '../../../shared/mounts/pointer-schema.ts'
import { expandHome } from '../../cli/extras.ts'
import type { Want } from '../edit/writes.ts'

/** 要把一个 Agent 指到哪、写哪些内容；挂载目录里的东西由 ../dir/ 生成，这里只管指向 */
export interface PointInput {
  def: CliDefinition
  /** <数据目录>/mount/<cli id>，/ 分隔 */
  dir: string
  /** 写进全局说明的整块；undefined 是不写 */
  block?: string
  /** 挂着的技能名；一个都没有时不建技能链接 */
  skills: string[]
  /** 带 name 的 MCP 条目；插件形式的条目在插件自己的 .mcp.json 里，这里只写放行 */
  servers: McpServer[]
  /** 勾了自动保护（哪怕只有一个）：钩子要写。插件形式的写在插件自己的目录里，不用另外写指向 */
  guards?: boolean
}

/** CLI 跟着面板的登记自己记下来的一处：不是面板写的，但没有面板的登记就不会有 */
export interface Echo {
  file: string
  path: string[]
}

export type PointerOf<K extends MountPointer['kind']> = Extract<MountPointer, { kind: K }>

/** 一种指向：要写哪几处、没有账本时怎么从文件里认出是面板写的 */
export interface Pointer<K extends MountPointer['kind']> {
  wants(a: PointInput, p: PointerOf<K>): Want[]
  /** 文件里带着面板标记的几处（别的数据目录写的，或账本丢了）；读不通的文件当没有 */
  strays(def: CliDefinition, p: PointerOf<K>): Promise<MountWrite[]>
  /** 卸下时要跟着清的、CLI 自己记下来的几处 */
  echoes?(p: PointerOf<K>): Echo[]
}

/** 账上、页面上的路径一律用 /：旧账本就是这样记的，同一个文件两种写法会被当成两处 */
export const placePath = (template: string) => expandHome(template).replaceAll('\\', '/')
