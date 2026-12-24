/**
 * 用户自己在面板里加的 MCP 服务（面板的 MCP 库，ADR 0113）：一律在「我的」、默认不勾，MCP 页的「外面也用」勾的也是它。
 * 只列全局生效的：按项目的只给打开了它的项目带，写进 Agent 的全局配置就变成每个项目都有了
 */
import type { McpServer } from '../../../shared/library.ts'
import { isPluginEntry } from '../../../shared/mcp-library/plugin-entry.ts'
import { MINE } from '../../../shared/mounts/categories.ts'
import { myMcpItemId } from '../../../shared/mounts/items.ts'
import { log } from '../../log.ts'
import { loadProjectMcp, onProjectMcpSaved } from '../../mcp-library/file.ts'
import { pageMcp } from '../../secrets/mcp.ts'
import { refreshMounts } from '../index.ts'
import { loadPicks, savePicks } from '../picks.ts'
import type { MountSource } from './source.ts'

const PREFIX = myMcpItemId('')

/** 页面上那一句：连到哪、跑什么；写在参数、地址里的令牌照 MCP 页的规矩只留末四位 */
function summary(sv: McpServer) {
  const [shown] = pageMcp({ servers: [{ ...sv, clis: [] }] }).servers
  const text = shown.transport === 'http' ? shown.url : [shown.command, ...shown.args].join(' ')
  return text.length > 100 ? `${text.slice(0, 100)}…` : text
}

export const myMcpSource: MountSource = {
  id: 'my-mcp',
  async entries() {
    return (
      Object.values(await loadProjectMcp())
        // 插件给面板外用的入口以前能「移到面板」：它已经有自己的一条，再列一份会挂出两套同样的工具
        .filter((e) => e.activation === 'global' && !isPluginEntry(e.server))
        .sort((a, b) => a.server.name.localeCompare(b.server.name))
        .map((e) => ({
          item: {
            id: myMcpItemId(e.server.name),
            kind: 'mcp' as const,
            category: MINE,
            name: e.server.name,
            desc: summary(e.server),
            source: 'mine' as const,
            recommend: false,
            requires: [],
          },
          serverName: e.server.name,
          server: async () => ({ server: e.server }),
        }))
    )
  },
}

/**
 * 库里已经没有的服务，勾选里也去掉：以后加一个同名的是另一个东西，留着会不问用户就带到外面去。
 * 改成按项目生效的还在库里，不去，改回来接着用原来的勾
 */
async function forgetGone() {
  const lib = await loadProjectMcp()
  const gone = (id: string) => id.startsWith(PREFIX) && !(id.slice(PREFIX.length) in lib)
  for (const [cli, p] of Object.entries((await loadPicks()).agents)) {
    if (![...p.on, ...p.off, ...p.seen].some(gone)) continue
    const keep = (ids: string[]) => ids.filter((id) => !gone(id))
    await savePicks(cli, { on: keep(p.on), off: keep(p.off), seen: keep(p.seen) })
  }
}

// 库里加、改、删了服务：挂着的 Agent 跟着换
onProjectMcpSaved(() => {
  void forgetGone()
    .catch((e) => log.warn('mounts', '删掉的 MCP 服务没能从勾选里去掉', { error: (e as Error).message }))
    .then(refreshMounts)
})
