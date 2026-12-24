/**
 * 面板自己给外面用的工具（ADR 0114）：查和记项目教训、自建工具、P4 改动归类、编译项目（./build.ts）。
 * 执行全用面板对话里现成的那几份，这里只把「哪个项目、谁在调、怎么问用户」接上，换掉外面用不了的部分。
 * 声明在 ./panel-decls.ts，加一个工具：那边写声明，下面 CALLS 里写怎么执行，shared/mounts/panel-groups.ts 归进一组
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import { withProjectParams } from '../../../shared/builtin/core.ts'
import { listText, showText } from '../../../shared/custom-tools/text.ts'
import { t } from '../../../shared/i18n.ts'
import { toolItemId } from '../../../shared/mounts/items.ts'
import { PANEL_GROUPS, PANEL_ID } from '../../../shared/mounts/panel-groups.ts'
import type { Project } from '../../../shared/schema.ts'
import { confirmDetail, findUsable, runSaved, type RunReply } from '../../custom-tools/run-saved.ts'
import { listTools } from '../../custom-tools/store.ts'
import { projectDocRoot } from '../../docs/root.ts'
import { lessonFromAgent, proposeKnowledge } from '../../knowledge/agent-record.ts'
import { projectKnowledge } from '../../knowledge/for-project.ts'
import { docRootOf } from '../../module-map.ts'
import { p4Runner, splitChangelists } from '../../p4-split.ts'
import { obj } from '../../panel-tools/custom-tool.ts'
import { KNOWLEDGE_LOOKUP } from '../../panel-tools/knowledge-lookup.ts'
import { KNOWLEDGE_RECORD } from '../../panel-tools/knowledge-record.ts'
import { str } from '../../panel-tools/types.ts'
import { P4_SPLIT } from '../../panel-tools/vcs.ts'
import { mcpText } from '../../plugins/mcp-endpoint/rpc.ts'
import type { McpCallContext, McpResult, McpTool } from '../../plugins/sdk.ts'
import { isP4 } from '../../tasks/helpers.ts'
import { externalDeps } from '../deps.ts'
import { BUILD_SCHEMA, projectBuild } from './build.ts'
import { extTool } from './ext-tool.ts'
import { whichProject } from './no-project.ts'
import { PANEL_DECLS, type PanelToolId } from './panel-decls.ts'
import type { ExtSource, ExtSourceAsk, ExtTool } from './source.ts'

/** 一次调用：认出来的项目、Agent 现在所在的目录、它的参数、这次调用的上下文 */
interface Call {
  project: Project
  cwd: string
  args: Record<string, unknown>
  ctx: McpCallContext
}

interface PanelToolOf extends Pick<McpTool, 'description' | 'inputSchema' | 'readOnly'> {
  /** 一定很快，不会回编号 */
  quick?: boolean
  /** 这个项目用不上就不列 */
  fits?: (p: Project) => Promise<boolean>
  call: (c: Call) => Promise<McpResult>
}

/** 角色列表套上这个项目里填的参数：文档根在哪要看「文档」角色 */
const agentsOf = async (p: Project) => withProjectParams(await externalDeps().agents(), p)

const words = (v: unknown) => (Array.isArray(v) ? v.map(String).filter((x) => x.trim()) : [])
const reply = (r: { ok: boolean; info: string }) => mcpText(r.info, !r.ok)
const said = (r: RunReply) => mcpText(r.text, r.error)
const textOf = (r: { content: { text: string }[]; isError?: boolean }) => mcpText(r.content[0]?.text ?? '', r.isError)

/** 相对路径先按 base 认；那里没有、另一头有，就是照另一头写的 */
const at = (f: string, base: string, other: string) => {
  const p = path.resolve(base, f)
  return !existsSync(p) && existsSync(path.resolve(other, f)) ? path.resolve(other, f) : p
}

/** 教训的范围是相对项目根写的；外面的 Agent 常给绝对路径，在子目录里开的会给相对那个目录的 */
function inProject({ project, cwd, args }: Call): string[] {
  return words(args.files).map((f) => {
    const rel = path.relative(project.path, at(f, project.path, cwd))
    return !rel || rel.startsWith('..') || path.isAbsolute(rel) ? f : rel.replaceAll('\\', '/')
  })
}

async function lookup(c: Call) {
  const k = await projectKnowledge(c.project, await agentsOf(c.project), c.ctx.taskId)
  return textOf(await KNOWLEDGE_LOOKUP.call(k, { ...c.args, files: inProject(c) }))
}

/** 和面板对话记的走同一条路（校验、先只在这个会话里生效、进待确认），只是不让直接改写用户已经收下的 */
async function record(c: Call) {
  const { project, args, ctx } = c
  const k = await projectKnowledge(project, await agentsOf(project), ctx.taskId)
  const pending = (r: { ok: boolean; info: string }) =>
    r.ok
      ? {
          ok: true,
          info: `已记为待确认：${str(args.title).trim()}。这个会话里现在就能查到；用户在面板的项目知识里点了才对所有对话生效。`,
        }
      : r
  const refuse = async (what: string) => ({ ok: false, info: `没有改：改写已经收下的${what}到面板里做。` })
  return textOf(
    await KNOWLEDGE_RECORD.call(
      {
        lessons: {
          ...k.lessons,
          record: async (input) =>
            pending(await lessonFromAgent(project.id, input, await k.lessons.list(), () => refuse('教训'), ctx.taskId)),
        },
        ...(k.experience && {
          experience: {
            ...k.experience,
            // 待确认里没有「改写哪一条」：带着 id 记进去会变成又多一条差不多的
            record: async (exp) =>
              exp.id
                ? refuse('经验')
                : pending(await proposeKnowledge(project.id, { kind: 'experience', exp }, ctx.taskId)),
          },
        }),
      },
      args,
    ),
  )
}

async function custom({ project, args, ctx }: Call) {
  const action = str(args.action)
  const id = str(args.id) || undefined
  if (action === 'list') return mcpText(listText((await listTools(project.id)).entries, str(args.query), true))
  if (action === 'show') {
    const found = await findUsable(project.id, id)
    return 'error' in found ? mcpText(found.error, true) : mcpText(showText(found.entry, true))
  }
  if (action !== 'run') return mcpText('这里只有 list / show / run：新建和修改自建工具到面板里做。', true)
  const where = {
    projectId: project.id,
    projectRoot: project.path,
    workDir: project.path,
    docRoot: await docRootOf(project.path, await agentsOf(project)).catch(() => undefined),
  }
  return said(
    await runSaved(id, obj(args.args), {
      where,
      signal: ctx.signal,
      confirm: async (tool, _scope, p) => {
        const r = await ctx.confirm?.({
          title: t('运行自建工具「{name}」？', { name: tool.name }),
          detail: confirmDetail(tool, p),
          // 工具自己设了运行前先问：权限表里「直接做」也要问
          perm: 'tools',
          must: true,
        })
        return { allow: !!r?.allow, info: r?.message || '没有执行：这个工具运行前要先问用户，现在问不了。' }
      },
    }),
  )
}

/** 外面没有「这个对话改过哪些」的账：不写清楚就分，会把别人打开的一起挪走 */
async function splitP4({ project, cwd, args }: Call) {
  const files = words(args.files).map((f) => (f.startsWith('//') ? f : at(f, cwd, project.path)))
  const from = str(args.from).trim()
  if (!files.length && !/^\d+$/.test(from))
    return mcpText(
      '没有动：外面不知道哪些是你改的，把这次改的文件写进 files，或者把要拆开的 pending 编号写进 from。',
      true,
    )
  const docs = await projectDocRoot(project.path, await agentsOf(project), 'p4')
  const d = obj(args.descriptions) ?? {}
  const descriptions = Object.fromEntries(
    Object.entries(d).filter((x): x is [string, string] => typeof x[1] === 'string'),
  )
  return reply(
    await splitChangelists(
      p4Runner(project.path),
      { descriptions, from: from || undefined, ...(files.length && { files }) },
      docs?.outside ? { skipUnder: docs.root } : {},
    ),
  )
}

const CUSTOM_SCHEMA = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['list', 'show', 'run'] },
    id: { type: 'string', description: 'show / run：工具 id' },
    args: { type: 'object', description: 'run：参数，按 show 列的名字填' },
    query: { type: 'string', description: 'list：按名字、说明过滤' },
  },
  required: ['action'],
}

const p4Def = P4_SPLIT.def()
const P4_SCHEMA = {
  ...p4Def.inputSchema,
  properties: {
    ...p4Def.inputSchema.properties,
    from: { type: 'string', description: 'pending 的编号：把混在里面的几类拆开，挪空后删掉原来的' },
    files: {
      type: 'array',
      items: { type: 'string' },
      description: '这次改的文件：绝对路径、depot 路径，或者相对你现在的目录',
    },
  },
}

const CALLS: Record<PanelToolId, PanelToolOf> = {
  knowledge_lookup: { ...KNOWLEDGE_LOOKUP.def(), readOnly: true, quick: true, call: lookup },
  knowledge_record: { ...KNOWLEDGE_RECORD.def(), readOnly: false, quick: true, call: record },
  // 跑自建工具可能很久，不标 quick：清单里跟着列 panel_job
  custom_tool: { description: '', inputSchema: CUSTOM_SCHEMA, readOnly: false, call: custom },
  p4_split_changelists: {
    description: '',
    inputSchema: P4_SCHEMA,
    readOnly: false,
    quick: true,
    fits: (p) => isP4(p.path),
    call: splitP4,
  },
  // 多半要几分钟，不标 quick
  project_build: {
    description: '',
    inputSchema: BUILD_SCHEMA,
    readOnly: false,
    fits: async () => !!externalDeps().background,
    call: (c) => projectBuild({ project: c.project, cwd: c.cwd, files: words(c.args.files), ctx: c.ctx }),
  },
}

/** 每一组对应一句用法，勾了才带 */
const HINTS: Record<string, string> = {
  knowledge: '动手改文件前先用 knowledge_lookup 传 files，看看这个项目在这些文件上踩过什么坑。',
  custom: '导表、检查、打包这类常规操作先用 custom_tool action=list 看有没有现成的工具。',
  build: '不开 VS 编译项目用 project_build，不要自己拼编译命令：它和别的编译排队，不会抢同一个目录。',
}

function toExt(name: PanelToolId, item: string, c: ExtSourceAsk): ExtTool | undefined {
  const { quick, fits: _f, call, ...def } = CALLS[name]
  return extTool({
    owner: PANEL_ID,
    item,
    decl: PANEL_DECLS[name],
    quick,
    tool: {
      ...def,
      name,
      call: async (args, ctx) =>
        c.project
          ? call({ project: c.project, cwd: c.session.cwd || c.project.path, args, ctx })
          : mcpText('没有执行：没认出是哪个面板项目。', true),
    },
  })
}

export const panelSource: ExtSource = {
  id: 'panel',
  async tools(c) {
    const groups = PANEL_GROUPS.filter((g) => c.checked.has(toolItemId(PANEL_ID, g.id)))
    const names = groups.flatMap((g) =>
      (g.tools as PanelToolId[]).map((name) => ({ name, item: toolItemId(PANEL_ID, g.id) })),
    )
    const want = names.filter((x) => !c.only || x.name === c.only)
    if (!want.length) return { tools: [] }
    const why = c.project ? '' : await whichProject(c)
    if (!c.project && !why) return { tools: [] }
    const tools: ExtTool[] = []
    for (const { name, item } of want) {
      // 还没定下是哪个项目时先列上：Agent 带上 project 再调就行
      if (c.project && (await CALLS[name].fits?.(c.project)) === false) continue
      const x = toExt(name, item, c)
      if (x) tools.push(x)
    }
    return {
      tools,
      ...(why && { blocked: Object.fromEntries(tools.map((x) => [x.name, why])) }),
      hint: groups.flatMap((g) => HINTS[g.id] ?? []).join('\n'),
    }
  },
}
