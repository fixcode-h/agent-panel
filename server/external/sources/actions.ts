/**
 * 插件登记的面板动作里写了 external 的（ADR 0114）：表格的 table.list 这类对外是工具 table_list。
 * 面板对话里它们经 app_do 调；外面不放开 app_do（面板自己的动作都在里面），一个动作变成一个工具。
 * 参数校验、执行、日志都走动作表的 runAppAction
 */
import path from 'node:path'
import { writeFile } from 'node:fs/promises'
import { z } from 'zod'
import { TEXT_MAX } from '../../../shared/external/limits.ts'
import { runAppAction } from '../../app-actions/index.ts'
import { clipPluginResult, type SaveFull } from '../../plugins/mcp-clip.ts'
import { mcpText } from '../../plugins/mcp-endpoint/rpc.ts'
import { pluginGate } from '../../plugins/project-gate.ts'
import { runningPlugin } from '../../plugins/runtime.ts'
import type { ExternalDecl, McpCallContext, McpTool, PluginAction } from '../../plugins/sdk.ts'
import { extTool, outsideName } from './ext-tool.ts'
import { whichProject } from './no-project.ts'
import { checkedPlugins, groupsOf } from './plugins.ts'
import type { ExtSource, ExtSourceAsk, ExtTool } from './source.ts'

type Open = PluginAction & { external: ExternalDecl }
type Said = Pick<ExternalDecl, 'description' | 'guide'>

/** 说明、报错里提到的动作名换成对外的工具名：外面没有 app_do，照动作名调不到 */
function renamer(names: readonly string[]) {
  const all = new RegExp(`(?<![\\w.])(${names.map((n) => n.replaceAll('.', '\\.')).join('|')})(?![\\w])`, 'g')
  return (text: string) => text.replace(all, outsideName)
}

/** 参数表、用法里的动作名也要换：里面每一段文字都过一遍 */
function renamed<T>(v: T, rename: (s: string) => string): T {
  if (typeof v === 'string') return rename(v) as T
  if (Array.isArray(v)) return v.map((x) => renamed(x, rename)) as T
  if (!v || typeof v !== 'object') return v
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, renamed(x, rename)])) as T
}

/** 动作自己的 projectId 不对外：它优先于认出来的项目，外面传别的 id 就绕过了认项目和「这个项目开没开」 */
function schemaOf(a: PluginAction) {
  const s = z.toJSONSchema(a.input, { io: 'input', unrepresentable: 'any' }) as {
    properties?: Record<string, unknown>
    required?: string[]
  } & Record<string, unknown>
  const { $schema: _s, ...rest } = s
  const { projectId, ...properties } = s.properties ?? {}
  const required = s.required?.filter((k) => k !== 'projectId')
  return {
    ownsProject: !!projectId,
    schema: { ...rest, type: 'object', properties, ...(s.required && { required }) },
  }
}

const saveBeside =
  (ctx: McpCallContext): SaveFull =>
  async (name, text) => {
    if (!ctx.outDir) return ''
    const file = path.join(ctx.outDir(), `${name}.txt`)
    await writeFile(file, text)
    return file
  }

function toTool(a: Open, projectId: string, rename: (s: string) => string): McpTool {
  const { ownsProject, schema } = schemaOf(a)
  const name = outsideName(a.name)
  return {
    name,
    description: rename(a.description),
    inputSchema: renamed(schema, rename),
    guide: renamed(
      { title: a.title, summary: a.title, useWhen: a.useWhen ?? '', ...(a.avoidWhen && { avoidWhen: a.avoidWhen }) },
      rename,
    ),
    readOnly: a.level === 'read',
    ...(a.level === 'danger' && { irreversible: true }),
    call: async ({ projectId: _p, ...args }, ctx) => {
      const r = await runAppAction(a.name, ownsProject ? { ...args, projectId } : args, {
        taskId: ctx.taskId,
        projectId,
        parentTaskId: '',
      })
      if (!r.ok) return mcpText(rename(r.error), true)
      const text = typeof r.result === 'string' ? r.result : JSON.stringify(r.result)
      return clipPluginResult(mcpText(text), `${name}-${Date.now()}`, saveBeside(ctx), TEXT_MAX)
    },
  }
}

/** 对外声明里写的说明也可能提到动作名 */
function declOf(d: ExternalDecl, rename: (s: string) => string): ExternalDecl {
  const said: Said = {
    ...(d.description && { description: d.description }),
    ...(d.guide && { guide: d.guide }),
  }
  return { ...d, ...renamed(said, rename) }
}

/** 要项目的现在能不能用：空串能用；undefined 是根本不在哪个项目里，不列 */
async function whyNot(c: ExtSourceAsk, pluginId: string): Promise<string | undefined> {
  if (!c.project) return (await whichProject(c)) || undefined
  const gate = await pluginGate(pluginId, c.project.id)
  return gate.on ? '' : (gate.reason ?? '')
}

export const actionSource: ExtSource = {
  id: 'plugin-actions',
  async tools(c) {
    const tools: ExtTool[] = []
    const blocked: Record<string, string> = {}
    for (const m of checkedPlugins(c.checked)) {
      const open = (runningPlugin(m.id)?.actions ?? []).filter((a): a is Open => !!a.external)
      const want = open.filter((a) => !c.only || outsideName(a.name) === c.only)
      if (!want.length) continue
      const rename = renamer(open.map((a) => a.name))
      const groups = groupsOf(m)
      const why = want.some((a) => a.external.needs?.includes('project')) ? await whyNot(c, m.id) : ''
      for (const a of want) {
        const needs = !!a.external.needs?.includes('project')
        if (needs && why === undefined) continue
        const item = groups.get(outsideName(a.name))
        const tool = toTool(a, c.project?.id ?? '', rename)
        const x = item && extTool({ owner: m.id, item, tool, decl: declOf(a.external, rename) })
        if (!x) continue
        tools.push(x)
        if (needs && why) blocked[x.name] = why
      }
    }
    return { tools, blocked }
  },
}
