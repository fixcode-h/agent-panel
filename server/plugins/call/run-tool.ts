/**
 * 执行一个插件工具的外壳（ADR 0114）：面板对话的插件会话（../mcp.ts）和对外入口（server/external/call.ts）都调它，
 * 限时、报错、截短只有这一份。守卫和记账不在这里：那两件事属于面板的「这一轮」，外面没有
 */
import { PLUGIN_FAULT_LEAD } from '../../../shared/tool-failures.ts'
import { log } from '../../log.ts'
import { clipPluginResult, type SaveFull } from '../mcp-clip.ts'
import { mcpText } from '../mcp-endpoint/rpc.ts'
import type { McpCallContext, McpResult, McpTool } from '../sdk.ts'

export interface RunToolInput {
  pluginId: string
  tool: McpTool
  args: Record<string, unknown>
  /** 外面中止它：这一轮结束、用户取消 */
  signal: AbortSignal
  /** 交给工具的上下文。signal 已经接上工具自己的时限，确认卡、进度要跟着它停 */
  ctx: (signal: AbortSignal) => McpCallContext
  /** 截短后全文存哪 */
  saveFull: SaveFull
  /** 最多回多少字，不写照插件结果的上限 */
  limit?: number
  /**
   * 中止之后等工具真的停下再返回（对外入口的作业靠它知道停没停，没停下时不能放下一个进来）。
   * 不写是马上按出错返回：面板对话里 CLI 那边已经不收结果了
   */
  untilStopped?: boolean
}

export interface RunToolOutput {
  result: McpResult
  changed?: McpResult['changed']
  verified?: McpResult['verified']
}

/**
 * 插件代码自己出的错（读了不存在的字段、fetch 没接住），不是插件写明原因抛的 Error：带上固定开头，Agent 不会当成自己参数写错，
 * 连着几次时面板也认得出是插件的问题（shared/tool-failures.ts 的 panelFault）。SyntaxError 不算：多半是用户的 JSON 写坏了
 */
const brokenCode = (e: unknown) =>
  !(e instanceof Error) || e instanceof TypeError || e instanceof ReferenceError || e instanceof RangeError

/** 跑工具：到了它声明的时限按出错返回并取消；被中止时照 untilStopped 决定等不等它 */
async function race({ tool, args, signal, ctx, untilStopped }: RunToolInput): Promise<McpResult> {
  const ctl = new AbortController()
  const stop = () => ctl.abort(signal.reason instanceof Error ? signal.reason : new Error('调用被取消'))
  if (signal.aborted) stop()
  else signal.addEventListener('abort', stop, { once: true })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    // 还没开始就取消了的不去跑
    if (ctl.signal.aborted) throw ctl.signal.reason
    const stopped = new Promise<never>((_, reject) => {
      const fail = () => {
        if (!untilStopped || !signal.aborted) reject(ctl.signal.reason)
      }
      ctl.signal.addEventListener('abort', fail, { once: true })
      if (tool.timeoutSec && tool.timeoutSec > 0)
        timer = setTimeout(
          () => ctl.abort(new Error(`工具 ${tool.name} 超过 ${tool.timeoutSec} 秒没有完成，已取消`)),
          tool.timeoutSec * 1000,
        )
    })
    return await Promise.race([tool.call(args, ctx(ctl.signal)), stopped])
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
  }
}

/**
 * 结构化结果旁边还有别的文字块（批量提醒、没撤回的改动提醒）时，把后面几段并进 structuredContent 的 tips、文字合成一块：
 * Claude Code 有 structuredContent 时只把它交给模型，提醒就悄悄丢了。有图片的不动，交给截短那一步去掉结构化的那份
 */
function mergeTips(r: McpResult): McpResult {
  const { structuredContent: sc, content } = r
  if (!sc || typeof sc !== 'object' || Array.isArray(sc) || content.length < 2) return r
  const texts = content.flatMap((c) => (c.type === 'text' ? [c.text] : []))
  if (texts.length !== content.length || ('tips' in sc && !Array.isArray(sc.tips))) return r
  const tips = [...((sc.tips as unknown[] | undefined) ?? []), ...texts.slice(1).filter((x) => x.trim())]
  return { ...r, content: [{ type: 'text', text: texts.join('\n\n') }], structuredContent: { ...sc, tips } }
}

/** 限时、出错前缀、有几个文字块时把提醒并进 structuredContent、截短、剥掉 changed / verified。不抛错 */
export async function runPluginTool(i: RunToolInput): Promise<RunToolOutput> {
  const { pluginId, tool } = i
  try {
    const { changed, verified, ...res } = await race(i)
    // 结果太长的存文件、只回头尾和路径（../mcp-clip.ts）：插件结果进了会话就一直占着上下文
    const result = await clipPluginResult(
      mergeTips(res),
      `plugin-${pluginId}-${tool.name}-${Date.now()}`,
      i.saveFull,
      i.limit,
    )
    return { result, changed, verified }
  } catch (e) {
    // 插件工具出错原样交给 Agent（不悄悄重试），日志里也记一笔方便排查
    log.warn('plugin', `插件工具出错：${pluginId}/${tool.name}`, { error: (e as Error)?.message })
    return { result: mcpText(`${brokenCode(e) ? PLUGIN_FAULT_LEAD : ''}${(e as Error)?.message ?? String(e)}`, true) }
  }
}
