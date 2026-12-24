/** 这个会话能看到哪些工具（ADR 0114）：勾了的 ∩ 声明了 external 的 ∩ 没设成「不许」的，来源见 ./sources/source.ts */
import { TOOL_NAME_MAX } from '../../shared/external/ids.ts'
import { log } from '../log.ts'
import { checkedItems } from '../mounts/index.ts'
import { pluginsRev } from '../plugins/runtime.ts'
import { currentRev } from './entry-file.ts'
import { PANEL_JOB, panelJobTool } from './job-tool.ts'
import { levelOf, permsReady } from './perms.ts'
import { actionSource } from './sources/actions.ts'
import { panelSource } from './sources/panel.ts'
import { pluginSource } from './sources/plugins.ts'
import type { ExtSource, ExtSourceAsk, ExtSourceCtx, ExtSourceResult, ExtTool } from './sources/source.ts'

export interface Catalog {
  tools: ExtTool[]
  /** 工具名 → 现在为什么用不了：照样列，调用时把原因当错误回 */
  blocked: Record<string, string>
  instructions: string
}

/** 工具重名时排在前面的算数；用法说明也按这个顺序拼，面板自己的最短，放最前 */
const sources: ExtSource[] = [panelSource, pluginSource, actionSource] // 模块状态：接线，加一种工具只在这里加一个

/** 临时多一个来源，返回去掉它的函数 */
export function addSource(s: ExtSource) {
  sources.push(s)
  return () => void sources.splice(sources.indexOf(s), 1)
}

/** 重建一次要问每个插件，最多几秒；两家开会话时会接连要好几遍 */
const KEEP_MS = 5000
const kept = new Map<string, { at: number; got: Promise<Catalog> }>() // 模块状态：缓存，丢了重建

const INSTRUCTIONS_MAX = 2000
/** 只有开头这一段两家一定带给模型（Codex 只留 250 字上下），最要紧的写在这里 */
const INTRO = '这些工具由用户电脑上的 Agent 面板提供。返回说面板没开时，请用户打开 Agent 面板再调一次。'
const INTRO_JOB = '返回编号（例如 x_3f9a）时用 panel_job 接着等，不要重新调原来的工具。'
const INTRO_NO = '用户没同意的事不要换别的办法绕过去。'

function instructionsOf(hints: string[], job: boolean) {
  const text = [INTRO + (job ? INTRO_JOB : '') + INTRO_NO, ...hints].join('\n\n')
  return text.length > INSTRUCTIONS_MAX ? `${text.slice(0, INSTRUCTIONS_MAX - 1)}…` : text
}

const told = new Set<string>() // 模块状态：运行时，同一件事只写一次日志：清单几秒就重建一次

function dropped(x: ExtTool, why: string) {
  const key = `${x.pluginId ?? ''}/${x.name}/${why}`
  if (told.has(key)) return
  told.add(key)
  log.warn('external', `这个工具没法给面板外的 Agent 用：${why}`, { tool: x.name, plugin: x.pluginId ?? '' })
}

/** 名字能用、勾着、没和前面的重名的 */
function keep(list: ExtTool[], names: Set<string>, checked: ReadonlySet<string>) {
  return list.filter((x) => {
    if (x.item && !checked.has(x.item)) return false
    if (x.name.length > TOOL_NAME_MAX) dropped(x, `名字超过 ${TOOL_NAME_MAX} 个字符`)
    else if (names.has(x.name)) dropped(x, '和别的工具重名')
    else return !!names.add(x.name)
    return false
  })
}

/** 一个来源出错不能让别的工具也列不出来 */
const ask = (s: ExtSource, c: ExtSourceAsk): Promise<ExtSourceResult> =>
  s.tools(c).catch((e) => {
    log.warn('external', '有一类工具列不出来', { source: s.id, error: (e as Error).message })
    return { tools: [] }
  })

async function build(c: ExtSourceAsk): Promise<Catalog> {
  const got = await Promise.all(sources.map((s) => ask(s, c)))
  const names = new Set<string>([PANEL_JOB])
  const tools: ExtTool[] = []
  const blocked: Record<string, string> = {}
  const hints: string[] = []
  for (const r of got) {
    const mine = keep(r.tools, names, c.checked).filter((x) => !x.fixedPerm || levelOf(x.fixedPerm) !== 'deny')
    tools.push(...mine)
    for (const x of mine) if (r.blocked?.[x.name]) blocked[x.name] = r.blocked[x.name]
    // 一个都没列出来的，用法说明也不带：说的是 Agent 看不到的工具
    if (r.hint && mine.length) hints.push(r.hint)
  }
  const job = tools.some((x) => !x.quick)
  return { tools: job ? [...tools, panelJobTool()] : tools, blocked, instructions: instructionsOf(hints, job) }
}

/**
 * 调用时只问这个名字归的那一个来源。设成了「不许」的照样给：由调用那边说清楚是哪一行、到哪里改，
 * 比回「没有这个工具」有用
 */
async function one(c: ExtSourceAsk & { only: string }): Promise<Catalog> {
  if (c.only === PANEL_JOB) return { tools: [panelJobTool()], blocked: {}, instructions: '' }
  for (const s of sources) {
    const r = await s.tools(c)
    const [x] = keep(
      r.tools.filter((t) => t.name === c.only),
      new Set(),
      c.checked,
    )
    if (!x) continue
    const why = r.blocked?.[x.name]
    return { tools: [x], blocked: why ? { [x.name]: why } : {}, instructions: '' }
  }
  return { tools: [], blocked: {}, instructions: '' }
}

/** only：调用时传要调的名字，不重建整份清单 */
export async function toolsFor({ only, ...c }: ExtSourceCtx & { only?: string }): Promise<Catalog> {
  await permsReady()
  const { session, project, want } = c
  const checked = await checkedItems(session.cli)
  if (only) return one({ ...c, checked, only })
  // 插件按会话给工具（要记着是谁在改），所以带上会话号；勾选、权限、插件一变 rev 就换
  const key = [session.id, session.cwd, project?.id, want, currentRev(), pluginsRev()].join('\n')
  const now = Date.now()
  for (const [k, v] of kept) if (now - v.at > KEEP_MS) kept.delete(k)
  const hit = kept.get(key)
  if (hit) return hit.got
  const got = build({ ...c, checked })
  kept.set(key, { at: now, got })
  got.catch(() => kept.delete(key))
  return got
}
