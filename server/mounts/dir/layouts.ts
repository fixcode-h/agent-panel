/**
 * 挂载目录里技能和 MCP 服务怎么放（注册表，ADR 0113）：按 CLI 定义里指向的种类走，一种指向一种放法，
 * 不按 CLI 的名字分。约定（AGENTS.md）每个 Agent 都有，不在这里
 */
import type { CliDefinition } from '../../../shared/clis.ts'
import type { McpServer } from '../../../shared/library.ts'
import { mcpServerObject } from '../../../shared/mcp-library/inject.ts'
import { MOUNT_NAME, type MountPointer } from '../../../shared/mounts/pointer-schema.ts'

export interface LayoutInput {
  def: CliDefinition
  /** 技能名 → 它的整棵树 */
  skills: ReadonlyMap<string, ReadonlyMap<string, Buffer>>
  servers: readonly McpServer[]
}

const json = (v: unknown) => Buffer.from(`${JSON.stringify(v, null, 2)}\n`, 'utf8')
/** 写在插件清单里、装着它的 Agent 会显示给用户的说明（不跟界面语言变，免得切一次语言就换一遍文件） */
const ABOUT = 'Agent 面板挂载的约定、技能和工具。在面板「设置 → Agent → 挂载到 Agent」里改勾选或卸下'

function skillFiles(skills: LayoutInput['skills'], under: string) {
  const out = new Map<string, Buffer>()
  for (const [name, files] of skills) for (const [rel, buf] of files) out.set(`${under}/${name}/${rel}`, buf)
  return out
}

/**
 * 本地插件市场：市场清单 + 一个插件，技能和 MCP 都在插件里。清单里不写版本号：
 * 插件是原地加载的，写了反而要跟着改
 */
function pluginMarket({ def, skills, servers }: LayoutInput): Map<string, Buffer> {
  const plugin = MOUNT_NAME
  const out = skillFiles(skills, `${plugin}/skills`)
  const store = def.mcpStore
  if (servers.length && store)
    out.set(
      MCP_FILE,
      json({ mcpServers: Object.fromEntries(servers.map((sv) => [sv.name, mcpServerObject(sv, store)])) }),
    )
  out.set(
    `${plugin}/.claude-plugin/plugin.json`,
    json({ name: plugin, description: ABOUT, author: { name: 'Agent Panel' } }),
  )
  out.set(
    '.claude-plugin/marketplace.json',
    json({
      name: MOUNT_NAME,
      owner: { name: 'Agent Panel' },
      plugins: [{ name: plugin, source: `./${plugin}`, description: ABOUT }],
    }),
  )
  return out
}

/** 插件带的 MCP 服务写在哪：里面有凭据，只给自己读 */
export const MCP_FILE = `${MOUNT_NAME}/.mcp.json`

interface Layout {
  files: (a: LayoutInput) => Map<string, Buffer>
  /** 技能放在哪个子目录；这种指向不带技能就没有 */
  skillsDir?: string
}

const LAYOUTS: Record<MountPointer['kind'], Layout> = {
  'plugin-market': { files: pluginMarket, skillsDir: `${MOUNT_NAME}/skills` },
  'skills-link': { files: ({ skills }) => skillFiles(skills, 'skills'), skillsDir: 'skills' },
  // 条目写在 Agent 自己的配置里，目录里没有东西
  'mcp-entries': { files: () => new Map() },
}

const layoutsOf = (def: CliDefinition) => (def.mount?.pointers ?? []).map((p) => LAYOUTS[p.kind])

export const layoutFiles = (a: LayoutInput) => new Map(layoutsOf(a.def).flatMap((l) => [...l.files(a)]))

/** 这个 Agent 的技能放在它那一份挂载目录的哪个子目录 */
export const mountedSkillsDir = (def: CliDefinition) => layoutsOf(def).find((l) => l.skillsDir)?.skillsDir
