/**
 * 挂载目录里技能和 MCP 服务怎么放（注册表，ADR 0113）：按 CLI 定义里指向的种类走，一种指向一种放法，
 * 不按 CLI 的名字分。约定（AGENTS.md）每个 Agent 都有，不在这里
 */
import type { CliDefinition } from '../../../shared/clis.ts'
import type { McpServer } from '../../../shared/library.ts'
import { mcpServerObject } from '../../../shared/mcp-library/inject.ts'
import { MOUNT_NAME, type GuardHooks, type MountPointer } from '../../../shared/mounts/pointer-schema.ts'
import { guardHooks } from './guard-hooks.ts'

export interface LayoutInput {
  def: CliDefinition
  /** 技能名 → 它的整棵树 */
  skills: ReadonlyMap<string, ReadonlyMap<string, Buffer>>
  servers: readonly McpServer[]
  /** 勾了自动保护（哪怕只有一个）：插件形式的要带上钩子 */
  guards?: boolean
}
type LayoutOf<K extends MountPointer['kind']> = (
  a: LayoutInput,
  p: Extract<MountPointer, { kind: K }>,
) => Map<string, Buffer>

const json = (v: unknown) => Buffer.from(`${JSON.stringify(v, null, 2)}\n`, 'utf8')
/** 写在插件清单里、装着它的 Agent 会显示给用户的说明（不跟界面语言变，免得切一次语言就换一遍文件） */
const ABOUT = 'Agent 面板挂载的约定、技能和工具。在面板「设置 → Agent → 挂载到 Agent」里改勾选或卸下'

function skillFiles(skills: LayoutInput['skills'], under: string) {
  const out = new Map<string, Buffer>()
  for (const [name, files] of skills) for (const [rel, buf] of files) out.set(`${under}/${name}/${rel}`, buf)
  return out
}

/** 插件自己的 hooks/hooks.json：不用在清单里登记，有这个文件就读 */
const hooksJson = (def: CliDefinition, events: GuardHooks) =>
  json({
    description: ABOUT,
    hooks: Object.fromEntries(
      guardHooks(def, events).map(({ event, matcher, command, timeout }) => [
        event,
        [{ ...(matcher && { matcher }), hooks: [{ type: 'command', command, timeout }] }],
      ]),
    ),
  })

/**
 * 本地插件市场：市场清单 + 一个插件，技能、MCP 和自动保护的钩子都在插件里。清单里不写版本号：
 * 插件是原地加载的，写了反而要跟着改
 */
const pluginMarket: LayoutOf<'plugin-market'> = ({ def, skills, servers, guards }, p) => {
  const plugin = MOUNT_NAME
  const out = skillFiles(skills, `${plugin}/skills`)
  const store = def.mcpStore
  if (servers.length && store)
    out.set(
      MCP_FILE,
      json({ mcpServers: Object.fromEntries(servers.map((sv) => [sv.name, mcpServerObject(sv, store)])) }),
    )
  if (guards && p.hooks) out.set(`${plugin}/hooks/hooks.json`, hooksJson(def, p.hooks))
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

interface Layout<K extends MountPointer['kind']> {
  files: LayoutOf<K>
  /** 技能放在哪个子目录；这种指向不带技能就没有 */
  skillsDir?: string
}

const LAYOUTS: { [K in MountPointer['kind']]: Layout<K> } = {
  'plugin-market': { files: pluginMarket, skillsDir: `${MOUNT_NAME}/skills` },
  'skills-link': { files: ({ skills }) => skillFiles(skills, 'skills'), skillsDir: 'skills' },
  // 条目写在 Agent 自己的配置里，目录里没有东西
  'mcp-entries': { files: () => new Map() },
  'hook-tables': { files: () => new Map() },
}

// 注册表按 kind 取出来的那一个只认自己那种参数，这里配好对
const layoutsOf = (def: CliDefinition) =>
  (def.mount?.pointers ?? []).map((p) => ({ p, l: LAYOUTS[p.kind] as unknown as Layout<typeof p.kind> }))

export const layoutFiles = (a: LayoutInput) =>
  new Map(layoutsOf(a.def).flatMap(({ p, l }) => [...l.files(a, p as never)]))

/** 这个 Agent 的技能放在它那一份挂载目录的哪个子目录 */
export const mountedSkillsDir = (def: CliDefinition) => layoutsOf(def).find((x) => x.l.skillsDir)?.l.skillsDir
