/**
 * 把一个工具加上它的对外声明（ExternalDecl）变成清单里的一条（ADR 0114）：说明换成对外的、补 project 参数、
 * 权限行补上前缀、算出弹窗里「要做什么」那一句。插件工具、插件动作、面板自己的工具都走这里
 */
import type { PermLevel } from '../../../shared/mounts/meta.ts'
import type { ExternalDecl, ExternalNeed, McpTool } from '../../plugins/sdk.ts'
import { plain } from '../ask.ts'
import type { ExtTool } from './source.ts'

/** 面板外给得了的。工具离不开别的（面板页面、用户原话、面板的某一轮）就不对外列 */
const GIVEN: readonly ExternalNeed[] = ['project', 'confirm']

export const givable = (d: ExternalDecl) => (d.needs ?? []).every((n) => GIVEN.includes(n))

/** 动作名换成对外的工具名：两家的工具名里都不能有点 */
export const outsideName = (name: string) => name.replaceAll('.', '_')

/** 清单里写的是权限行的短 id，全名前面带插件 id（面板自己的是 panel） */
export const permId = (owner: string, row: string) => `${owner}.${row}`

/** 固定归的那一行被设成了「不许」：整个不列。levelOf 由调用方给：挂载页和清单都要判断 */
export const denied = (owner: string, d: ExternalDecl, levelOf: (id: string) => PermLevel) =>
  typeof d.perm === 'string' && levelOf(permId(owner, d.perm)) === 'deny'

type Schema = { properties?: Record<string, unknown> } & Record<string, unknown>

const PROJECT_ARG = { type: 'string', description: '只在返回里说有好几个项目时才传：项目名、id 或路径' }

/**
 * 需要项目的一律多一个 project 参数，不等有歧义再加：Codex 一个会话里的清单从头到尾不变。
 * 工具自己有同名参数的不动
 */
function withProject(tool: McpTool): Pick<McpTool, 'inputSchema' | 'call'> {
  const schema = tool.inputSchema as Schema
  if (schema.properties && 'project' in schema.properties) return tool
  return {
    inputSchema: { ...schema, type: 'object', properties: { ...schema.properties, project: PROJECT_ARG } },
    // 工具自己不认识它，有的会因为多出来的参数报错
    call: ({ project: _p, ...args }, ctx) => tool.call(args, ctx),
  }
}

const digest = (args: Record<string, unknown>) =>
  Object.entries(args)
    .filter(([k, v]) => k !== 'project' && v !== undefined && v !== '')
    .map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`)
    .join('，')

function whatOf(tool: McpTool, d: ExternalDecl) {
  const title = d.guide?.title ?? tool.guide?.title ?? tool.name
  return (args: Record<string, unknown>) => {
    let said = ''
    try {
      said = d.ask?.(args) ?? ''
    } catch {
      // 工具自己的那一句算不出来（参数写错了类型）：用下面通用的，要做什么照样看得到
    }
    const more = said ? '' : digest(args)
    return plain(said || (more ? `${title}：${more}` : title))
  }
}

export interface ExtToolInput {
  /** 权限行的前缀：插件 id，面板自己的是 panel */
  owner: string
  /** 挂载页的条目 id */
  item: string
  tool: McpTool
  decl: ExternalDecl
  quick?: boolean
}

/** 声明里有外面给不了的，返回 undefined */
export function extTool({ owner, item, tool, decl, quick }: ExtToolInput): ExtTool | undefined {
  if (!givable(decl)) return undefined
  const { perm } = decl
  const needsProject = !!decl.needs?.includes('project')
  return {
    name: tool.name,
    item,
    perms: (args) => {
      if (typeof perm === 'string') return [permId(owner, perm)]
      try {
        return [perm(args)].flat().map((row) => permId(owner, row))
      } catch {
        return [] // 算不出归哪一行：空的按先问（shared/external/perms.ts 的 strictest）
      }
    },
    ...(typeof perm === 'string' && { fixedPerm: permId(owner, perm) }),
    needsProject,
    what: whatOf(tool, decl),
    ...(decl.exclusive && { exclusive: decl.exclusive }),
    ...(quick && { quick }),
    pluginId: owner,
    tool: {
      ...tool,
      ...(needsProject && withProject(tool)),
      ...(decl.description && { description: decl.description }),
      ...(decl.guide && { guide: decl.guide }),
    },
  }
}
