/**
 * 工具后的几条内置提醒（只补一句说明，不拦）：
 * - 原地打转（loop-hint）：同一条命令连续失败到设置的次数；
 * - 参数传错（arg-table-hint，A2）：MCP 工具报参数错时，把这个工具真实的参数表补给模型；
 *   JetBrains IDE 报「定不了项目」时，按工作目录挑出该传的 projectPath（ideProjectHint，同一个开关）；
 * - 搜索把报错扔掉了（hideErrorsHint，跟「搜索规范」一个开关）：只差 2>/dev/null 的搜索放行，跑完提醒一句；
 * - 面板自己的工具连着失败（panelFaultHint）：不是设置里的钩子，由事件流调（server/exec/panel-fault.ts）——Codex 的工具后钩子
 *   报不出失败，连不上、被 CLI 拒掉的调用连钩子都不触发，只有事件流两家都看得到。
 *
 * 从 dispatch.ts 的 hookOptions 挪出来：那个函数已经很长，新提醒写成独立函数、入参写清楚要什么（docs/lessons/structure.md）。
 * 只看工具调用的事实（工具名、参数、输出、是不是失败），不看模型回复的文字（ADR 0041、0049）。
 */
import type { HookFacts } from '../../shared/hooks/index.ts'
import type { ToolUse } from '../../shared/schema.ts'
import { argErrorIn, ownToolOf, panelFault } from '../../shared/tool-failures.ts'
import {
  paramTableText,
  resolveMcpTool,
  type KnownServer,
  type ParamBrief,
} from '../../shared/mcp-catalog/tool-params.ts'
import { openProjectsIn, pickIdeProject, samePath } from '../../shared/mcp-catalog/ide-project.ts'
import { taskMap, taskSet } from '../runtime/task-state.ts'
import { forgetIdeProject, rememberIdeProject } from '../mcp-catalog/ide-project.ts'

/** 原地打转提醒：每个对话里每条命令连续失败了几次（成功一次就清零） */
const fails = taskMap<Map<string, number>>('hooks.tool-after-hints 命令连续失败') // 运行时（task-state 登记，对话删掉时跟着清）：「说过一次」的记录，重启后最多再提醒一次
/** 面板工具连着失败：每个对话里每个工具（服务/工具）、每个服务各连着几次，成功一次就清零 */
const faults = taskMap<Map<string, FaultRun>>('hooks.tool-after-hints 面板工具连续失败') // 运行时（task-state 登记，对话删掉时跟着清）：重启后从头数，面板的毛病重启后也可能已经好了
/** 参数传错提醒：每个对话里推过参数表的工具（服务/工具），同一个工具一个对话只推一次 */
const argHinted = taskMap<Set<string>>('hooks.tool-after-hints 参数表推过') // 运行时（task-state 登记，对话删掉时跟着清）：「说过一次」的记录，重启后最多再提醒一次
/** 定不了项目提醒：每个对话里说过的话，一样的不说第二遍 */
const projHinted = taskMap<Set<string>>('hooks.tool-after-hints 项目路径说过') // 运行时（task-state 登记，对话删掉时跟着清）：「说过一次」的记录，重启后最多再提醒一次

/** 搜索吞报错提醒：说过的对话，一个对话只说一次 */
const hideErrorsHinted = taskSet('hooks.tool-after-hints 搜索吞报错提醒过') // 运行时（task-state 登记，对话删掉时跟着清）：「说过一次」的记录，重启后最多再提醒一次

/** 原地打转：同一条 shell 命令连续失败到 times 次时补一句；CLI 报不出失败（failed 为 undefined）的不算 */
export function loopHint(taskId: string, facts: HookFacts, times: number): string {
  const tool = facts.tool
  if (!tool || tool.kind !== 'shell' || tool.result?.failed === undefined) return ''
  const key = String(tool.input.command ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!key) return ''
  const mine = fails.get(taskId) ?? new Map<string, number>()
  fails.set(taskId, mine)
  if (!tool.result.failed) {
    mine.delete(key)
    return ''
  }
  const n = (mine.get(key) ?? 0) + 1
  mine.set(key, n)
  if (n !== Math.max(1, times)) return ''
  return `【面板】这条命令已经连续失败 ${n} 次了：${key.slice(0, 120)}。先停下来想清楚原因，换个思路（看报错原文、查配置、缩小范围）；确实卡住了就说明卡在哪、需要什么。`
}

/** 面板工具连着失败到这个次数，就按「可能是面板的问题」处理 */
export const PANEL_FAULT_TIMES = 3

interface FaultRun {
  n: number
  /** 这几次失败的是哪几个工具（按服务数的会有几个） */
  tools: Set<string>
}

export interface PanelFaultHint {
  server: string
  tools: string[]
  n: number
  /** 最后一次的报错原文 */
  error: string
  /** 告诉 Agent 的话 */
  tip: string
}

/**
 * 面板自己的工具（含插件带的）连着失败：同一个工具第 3 次时返回一次提示，成功一次就清零。
 * 坏在整个服务上的（连不上、没回应、整批被 CLI 拒掉，见 shared/tool-failures.ts 的 panelFault）另外按服务数：
 * 2026-12-18 那次 5 个不同的工具各被拒一次，只按工具数永远到不了 3 次。
 * 业务上的失败（参数写错、按规则退回）不加也不清：它说明不了工具好没好。
 * refused 问的是用户自己有没有拒绝过这个工具：Codex 里用户点拒绝和 CLI 自己拒掉，回来的是同一句话
 */
export function panelFaultHint(
  taskId: string,
  tool: ToolUse,
  refused: (own: { server: string; tool: string }) => boolean,
): PanelFaultHint | undefined {
  const own = ownToolOf(tool)
  if (!own) return undefined
  const mine = faults.get(taskId) ?? new Map<string, FaultRun>()
  const key = `${own.server}/${own.tool}`
  if (!tool.failed) {
    mine.delete(key)
    mine.delete(own.server)
    return undefined
  }
  const fault = panelFault(tool)
  if (!fault || refused(own)) return undefined
  faults.set(taskId, mine)
  const bump = (k: string) => {
    const run = mine.get(k) ?? { n: 0, tools: new Set<string>() }
    mine.set(k, run)
    run.n++
    run.tools.add(own.tool)
    return run
  }
  const byTool = bump(key)
  const byServer = fault.scope === 'server' ? bump(own.server) : undefined
  // 服务的那条已经说过了（超过 3 次），里面单个工具再到 3 次就不重复说
  const hit =
    byServer?.n === PANEL_FAULT_TIMES
      ? byServer
      : byTool.n === PANEL_FAULT_TIMES && !(byServer && byServer.n > PANEL_FAULT_TIMES)
        ? byTool
        : undefined
  if (!hit) return undefined
  const tools = [...hit.tools]
  const error = (tool.output ?? '').trim()
  return {
    server: own.server,
    tools,
    n: hit.n,
    error,
    tip:
      `【面板】面板工具 ${tools.map((x) => `\`${x}\``).join('、')} 连着 ${hit.n} 次没调成，最后一次的报错：${error.split('\n')[0].slice(0, 200)}\n` +
      '多半是面板自己的问题，不是你的参数写错：不要再重试，也不要换着参数试。换个不用它的办法接着做；非它不可就停下来，把想做什么、报错是什么告诉用户，问他怎么办。对话里已经给用户留了提示和导出对话的入口。',
  }
}

/**
 * 搜索只差 2>/dev/null（2>$null）一处不合规范（用户 2026-12-23）：以前整条退回，多一次请求只为去掉它；现在照跑，结果后面提醒一句。
 * hid 由守卫按同一份规范判断（guards.ts 的 searchHidErrors）。一个对话只说一次：说过还带着也不再退回，多说只是噪音
 */
export function hideErrorsHint(taskId: string, hid: () => boolean): string {
  if (hideErrorsHinted.has(taskId) || !hid()) return ''
  hideErrorsHinted.add(taskId)
  return '【面板】这次搜索带着 `2>/dev/null`（`2>$null`），照跑了，但报错被扔掉了：路径写错、没有权限时看起来都像没搜到。这次要是没有结果，去掉它再跑一次才能说没有；之后的搜索不要再加。'
}

/** 参数传错提醒要的外部数据：缓存里问过的服务，和某个工具的参数表（都从 mcp-catalog/external-titles.ts 来） */
export interface ArgHintDeps {
  servers: () => Promise<KnownServer[]>
  params: (server: string, tool: string) => Promise<ParamBrief[] | undefined>
}

/**
 * 参数传错：别家 MCP 工具（不是面板自己的、不是读写跑命令）的结果按报错匹配表（shared/tool-failures.ts 的 ARG_ERROR_RULES）
 * 认出是参数错时，把缓存里这个工具真实的参数表补给模型，让它照表改、不要换个值原样再试。
 * 缓存里没有参数表（还没问过这个服务）时也提醒，改成让它照报错列出的参数改、先加载工具说明。
 * CLI 报得出成功的（failed === false）不看：成功结果里出现「unknown parameter」这类字样多半是查到的内容
 */
export async function argHint(taskId: string, facts: HookFacts, deps: ArgHintDeps): Promise<string> {
  const tool = facts.tool
  if (!tool || tool.kind !== 'any' || tool.panel || !tool.result || tool.result.failed === false) return ''
  if (!argErrorIn(tool.result.output)) return ''
  const hit = resolveMcpTool(tool.name, tool.input, await deps.servers())
  const key = hit ? `${hit.server}/${hit.tool}` : tool.name
  const done = argHinted.get(taskId) ?? new Set<string>()
  argHinted.set(taskId, done)
  if (done.has(key)) return ''
  done.add(key)
  const params = hit && (await deps.params(hit.server, hit.tool))
  const name = hit ? `${hit.server} 服务的 \`${hit.tool}\`` : `\`${tool.name}\``
  const keep = '照它改参数再调，不要换个值原样再试，也不要把别的工具的参数（比如 IDE 自带工具的 projectPath）照搬过来。'
  if (params)
    return `【面板】${name} 报参数不对。它真实的参数表（服务自己报的）：${paramTableText(params)}。${keep}${hit?.tool !== tool.name && hit?.tool ? `经 execute_tool 转调时 command 写成「${hit.tool} --参数名 值」。` : ''}`
  return `【面板】${name} 报参数不对：照报错里列出的可用参数改；看不到它的参数表的，先加载这个工具的说明再调。${keep}`
}

/** 定不了项目提醒要的：缓存里问过的服务、面板项目 id、这一轮的工作目录和项目目录（按顺序比） */
export interface IdeProjectDeps {
  servers: ArgHintDeps['servers']
  projectId: string
  dirs: string[]
}

/**
 * JetBrains IDE 的 MCP 服务开着多个项目时，调用里没 projectPath 就直接报「Unable to determine the target project」，
 * 工具本身跑不到（lua_code 也一样，用户 2026-11-23 报）。报错里带着已开项目的列表：面板按工作目录挑出对的那个，
 * 让 Agent 带上它重调，并记下来（server/mcp-catalog/ide-project.ts），下一轮的调用规矩里直接写出；挑不出来时让它把列表给用户选，
 * 不自己猜着一个个试。只看工具结果，不看模型回复
 */
export async function ideProjectHint(taskId: string, facts: HookFacts, deps: IdeProjectDeps): Promise<string> {
  const tool = facts.tool
  if (!tool || tool.kind !== 'any' || tool.panel || !tool.result || tool.result.failed === false) return ''
  const open = openProjectsIn(tool.result.output)
  if (!open) return ''
  const hit = resolveMcpTool(tool.name, tool.input, await deps.servers())
  const server = hit?.server ?? tool.name.split('__').at(-2) ?? ''
  const tried = typeof tool.input.projectPath === 'string' ? tool.input.projectPath : ''
  let { path, candidates } = pickIdeProject(open, deps.dirs)
  // 挑出来的就是这次传了还失败的：不再让它重试同一个，交给用户
  if (path && tried && samePath(path, tried)) {
    forgetIdeProject(deps.projectId, server)
    candidates = open.filter((p) => !samePath(p, tried))
    path = undefined
  }
  const routed = hit && hit.tool !== tool.name.split('__').at(-1)
  let text: string
  if (path) {
    rememberIdeProject(deps.projectId, server, path)
    text = `【面板】IDE 开着多个项目，这次调用没定下是哪个。按面板当前项目对上的是 \`${path}\`：给这次调用加参数 \`projectPath\`=\`${path}\` 原样重调${routed ? `（经 execute_tool 转调时 command 里加 \`--projectPath "${path}"\`）` : ''}；这个对话里之后调${server ? ` ${server} 服务` : '这个 IDE 服务'}的工具都带上它。`
  } else {
    const list = candidates.length ? candidates.map((p, i) => `${i + 1}. ${p}`).join('\n') : '（报错里没列出来）'
    text = `【面板】IDE 开着多个项目，面板按当前项目（${deps.dirs.filter(Boolean)[0] ?? '工作目录'}）对不上该用哪一个${tried ? `，传的 \`${tried}\` 也不对` : ''}。IDE 已开的项目：\n${list}\n停下来把这个编号列表给用户，问这次要查哪个项目，用户选了再带 \`projectPath\` 重调；不要自己挑一个试，也不要原样重试。`
  }
  const done = projHinted.get(taskId) ?? new Set<string>()
  projHinted.set(taskId, done)
  if (done.has(text)) return ''
  done.add(text)
  return text
}
