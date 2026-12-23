/**
 * 自建工具的存放（ADR 0082）：
 * - 项目：文档根/AgentPanel/Tools/<id>.json，走 projectData（ADR 0078），P4 工作区里先签出、新文件 add；
 * - 全局：<数据目录>/tools/<id>.json，只在这台电脑上。
 * 同一个 id 两处都有时用项目的，全局那份标成被盖住。读不进来的文件不悄悄跳过，带着原因列出来
 */
import { existsSync } from 'node:fs'
import { readdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { CustomTool, nextVersion, TOOL_ID, type ToolEntry, type ToolScope } from '../../shared/custom-tools/schema.ts'
import type { ToolSaved } from '../../shared/api-contract/custom-tools.ts'
import { draftProblems } from '../../shared/custom-tools/expand.ts'
import { DATA_DIR, writeTextAtomic } from '../store.ts'
import { t } from '../../shared/i18n.ts'
import { projectData, untrackedText } from '../project-data/index.ts'
import { removeTracked } from '../vcs/tracked-files.ts'

export const GLOBAL_TOOLS_DIR = path.join(DATA_DIR, 'tools')

/** 最近一次运行：只在内存里，管理页和提示词排序用 */
const lastRuns = new Map<string, NonNullable<ToolEntry['last']>>() // 模块状态：运行时，丢了只是列表上少个绿点，重启后重新记

const runKey = (scope: ToolScope, id: string, projectId?: string) =>
  `${scope}:${scope === 'project' ? projectId : ''}:${id}`

/** 一个工具跑完了（noteRun 记下的那一次）：插件按它知道「Lua 编译完了」「导完表了」，不用各自包一层 */
export interface ToolRunEvent {
  scope: ToolScope
  id: string
  projectId?: string
  ok: boolean
  ms: number
}

const runListeners = new Set<(e: ToolRunEvent) => void>() // 模块状态：运行时订阅，插件启用时加、停用时退

/** 订阅工具跑完的事件，返回退订函数 */
export function onToolRun(fn: (e: ToolRunEvent) => void): () => void {
  runListeners.add(fn)
  return () => runListeners.delete(fn)
}

export function noteRun(
  scope: ToolScope,
  id: string,
  projectId: string | undefined,
  r: NonNullable<ToolEntry['last']>,
) {
  lastRuns.set(runKey(scope, id, projectId), r)
  for (const fn of runListeners) {
    try {
      fn({ scope, id, ...(projectId ? { projectId } : {}), ok: r.ok, ms: r.ms })
    } catch (e) {
      // 订阅方（插件）出错不影响工具本身的结果，但要留痕
      console.warn(`[custom-tools] 工具跑完的订阅出错：${(e as Error).message}`)
    }
  }
}

export async function projectToolsDir(projectId: string) {
  return (await projectData(projectId, 'Tools')).shared
}

async function readDir(dir: string, scope: ToolScope): Promise<ToolEntry[]> {
  const names = await readdir(dir).catch(() => [] as string[])
  const out: ToolEntry[] = []
  for (const n of names.filter((x) => x.endsWith('.json')).sort()) {
    const file = path.join(dir, n)
    try {
      const raw = JSON.parse(await readFile(file, 'utf8'))
      const r = CustomTool.safeParse(raw)
      if (!r.success) {
        out.push({
          scope,
          file,
          error: `格式不对：${r.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('；')}`,
        })
        continue
      }
      if (`${r.data.id}.json` !== n) {
        out.push({ scope, file, error: `文件名要和 id 一样（id 是 ${r.data.id}）` })
        continue
      }
      out.push({ scope, file, tool: r.data })
    } catch (e) {
      out.push({ scope, file, error: `读不进来：${(e as Error).message}` })
    }
  }
  return out
}

/** 这个项目能用的全部工具（项目的在前）；不在项目里只有全局的 */
export async function listTools(projectId?: string): Promise<{ entries: ToolEntry[]; projectDir?: string }> {
  const projectDir = projectId ? await projectToolsDir(projectId).catch(() => undefined) : undefined
  const own = projectDir ? await readDir(projectDir, 'project') : []
  const global = await readDir(GLOBAL_TOOLS_DIR, 'global')
  const ids = new Set(own.flatMap((e) => (e.tool ? [e.tool.id] : [])))
  const entries = [...own, ...global.map((e) => (e.tool && ids.has(e.tool.id) ? { ...e, shadowed: true } : e))]
  return {
    entries: entries.map((e) => {
      const last = e.tool && lastRuns.get(runKey(e.scope, e.tool.id, projectId))
      return last ? { ...e, last } : e
    }),
    ...(projectDir ? { projectDir } : {}),
  }
}

/** 按 id 找能用的那一个（项目优先）；scope 指定时只找那一处 */
export async function findTool(projectId: string | undefined, id: string, scope?: ToolScope) {
  const { entries } = await listTools(projectId)
  return entries.find((e) => e.tool?.id === id && (scope ? e.scope === scope : !e.shadowed))
}

async function dirOf(scope: ToolScope, projectId?: string) {
  if (scope === 'global') return GLOBAL_TOOLS_DIR
  if (!projectId) throw new Error('不在项目里，只能存成全局工具')
  return projectToolsDir(projectId)
}

/**
 * 保存：同 id 已有时 replace 才更新（版本 +1，旧版本的命令留进历史），否则报错。
 * 版本、历史、时间、停不停用由面板管，草稿里带的不算
 */
export async function saveTool(input: {
  projectId?: string
  scope: ToolScope
  draft: Record<string, unknown>
  replace: boolean
  note?: string
  by?: string
}): Promise<ToolSaved> {
  const parsed = CustomTool.safeParse({ ...input.draft, version: 1, history: [] })
  if (!parsed.success)
    throw new Error(
      `工具定义不对：${parsed.error.issues.map((i) => `${i.path.join('.') || '（整体）'} ${i.message}`).join('；')}`,
    )
  const tool = parsed.data
  if (!TOOL_ID.test(tool.id)) throw new Error(`id 只能用小写字母、数字和 -，以字母开头：${tool.id}`)
  const problems = draftProblems(tool)
  if (problems.length) throw new Error(problems.join('；'))
  const dir = await dirOf(input.scope, input.projectId)
  const file = path.join(dir, `${tool.id}.json`)
  const old = existsSync(file) ? CustomTool.safeParse(JSON.parse(await readFile(file, 'utf8').catch(() => '{}'))) : null
  if (old && !input.replace) throw new Error(`已经有 id 为 ${tool.id} 的工具了：选「更新它」或换一个 id`)
  const prev = old?.success ? old.data : undefined
  // 停不停用只由用户在页面上点（setToolOff），保存只跟着已有的那份走：Agent 更新一个停用着的工具不能顺手把它开回来。
  // 停用只管这台电脑上的全局工具：带进项目会让所有人都用不了，还没有地方能开回来
  delete tool.off
  if (input.scope === 'global' && prev?.off) tool.off = true
  const next = nextVersion(tool, prev, { by: input.by, note: input.note, now: new Date().toISOString() })
  const text = JSON.stringify(next, null, 2) + '\n'
  let untracked = ''
  if (input.scope === 'project')
    untracked = untrackedText(await (await projectData(input.projectId!, 'Tools')).write(file, text))
  else await writeTextAtomic(file, text)
  return { scope: input.scope, file, tool: next, ...(untracked && { untracked }) }
}

/** 停用、重新启用一个全局工具：只改这一个标记，不算新版本 */
export async function setToolOff(id: string, off: boolean): Promise<ToolSaved> {
  const e = await findTool(undefined, id, 'global')
  if (!e?.tool) throw new Error(t('没有这个工具：{id}', { id }))
  const { off: _old, ...rest } = e.tool
  const tool: CustomTool = off ? { ...rest, off } : rest
  await writeTextAtomic(e.file, JSON.stringify(tool, null, 2) + '\n')
  return { scope: 'global', file: e.file, tool }
}

/** 删除：项目工具在 P4 工作区里同时标记删除（由用户决定什么时候提交），别处直接删文件 */
export async function removeTool(projectId: string | undefined, scope: ToolScope, id: string) {
  if (!TOOL_ID.test(id)) return { ok: false, info: `id 不对：${id}` }
  const file = path.join(await dirOf(scope, projectId), `${id}.json`)
  if (!existsSync(file)) return { ok: false, info: `没有这个工具：${id}` }
  if (scope === 'project') {
    const why = await removeTracked(file)
    return { ok: true, info: why ? t('已删除，但没记进 P4，提交前自己在 P4V 里补上：{why}', { why }) : '' }
  }
  await rm(file, { force: true })
  return { ok: true, info: '' }
}

/** 复制到另一个范围；move 时删掉原来的 */
export async function copyTool(
  projectId: string | undefined,
  from: ToolScope,
  id: string,
  to: ToolScope,
  move: boolean,
) {
  const src = await findTool(projectId, id, from)
  if (!src?.tool) throw new Error(`没有这个工具：${id}`)
  const { version: _v, history: _h, ...draft } = src.tool
  const exists = await findTool(projectId, id, to)
  const saved = await saveTool({ projectId, scope: to, draft, replace: !!exists, by: src.tool.createdBy })
  const gone = move ? (await removeTool(projectId, from, id)).info : ''
  return gone ? { ...saved, untracked: [saved.untracked, gone].filter(Boolean).join('；') } : saved
}
