/**
 * 本地插件市场（Claude Code 这类）：设置文件里登记一个目录市场、打开里面那一个插件，再给插件带的 MCP 服务放行。
 * 技能、MCP 条目都在插件目录里（../dir/layouts.ts），以后改勾选多半不用再动这个文件
 */
import { MOUNT_NAME } from '../../../shared/mounts/name.ts'
import { fillMarket, marketStrays, PLUGIN_ID } from '../edit/strays.ts'
import type { TextWant } from '../edit/writes.ts'
import { readOr } from './files.ts'
import { placePath, type Pointer } from './types.ts'

const key = (file: string, path: string[], value: unknown): TextWant => ({ kind: 'json-key', file, path, value })

export const pluginMarket: Pointer<'plugin-market'> = {
  wants({ dir, servers }, p) {
    const file = placePath(p.settings)
    return [
      key(file, [p.marketsKey, MOUNT_NAME], { source: { source: 'directory', path: dir } }),
      key(file, [p.pluginsKey, PLUGIN_ID], true),
      ...servers.map((sv): TextWant => ({
        kind: 'json-item',
        file,
        path: p.allowPath,
        value: fillMarket(p.allowRule, sv.name),
      })),
    ]
  },
  async strays(_def, p) {
    const file = placePath(p.settings)
    return marketStrays(await readOr(file), file, p)
  },
  echoes: (p) => p.known.map((k) => ({ file: placePath(k.file), path: k.path.map((x) => fillMarket(x)) })),
}
