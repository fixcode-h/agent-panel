/**
 * 一次调用里的工具行：按调用 id 找到那一行，把晚到的结果、边跑边来的输出补上去。
 * 从 runner.ts 拆出来（文件行数上限，见 docs/lessons/file-caps.md）；建行、计时仍在 runAgent 里
 */
import type { ToolUse } from '../../shared/schema.ts'
import type { CliEvent } from './parsers.ts'
import { servedResult } from '../../shared/tool-gateway/takeover-spec.ts'

/** 留着的命令输出最多这么多字（只留最后一段，最新的输出最有用） */
const MAX_LIVE_OUTPUT = 8000
const tail = (s: string) => (s.length > MAX_LIVE_OUTPUT ? '…' + s.slice(-MAX_LIVE_OUTPUT) : s)

/**
 * endTool：结果到了，收掉运行中标记、记下耗时（runAgent 的那个）。
 * denyMark：CLI 交回钩子拒绝说明时加的前缀（CLI 定义 takeover.denyMark），面板代答的结果按它去掉、不标出错。
 * toolStart：还在跑的工具从什么时候开始计时（runAgent 的那个），工具真正开始跑时（started）改成那一刻
 */
export function createToolRows(endTool: (x: ToolUse) => void, denyMark = '', toolStart?: Map<ToolUse, number>) {
  const toolsById = new Map<string, ToolUse>()
  /**
   * 工具行还没建好就到了的输出增量（有的 CLI 先推输出、后报调用）。
   * 按 id 先攒着，等 tool 事件建好行时补上，不然开头这段输出会丢
   */
  const earlyDeltas = new Map<string, string>()
  return {
    /** 按工具调用编号取那一行（权限请求带了编号时，放行小标直接挂到它上面） */
    row: (id: string) => toolsById.get(id),
    /** tool 事件建好了这一行：登记 id */
    added(id: string, tool: ToolUse) {
      toolsById.set(id, tool)
      // 输出比调用先到：补到刚建好的行上，并把这一行标成还在跑，界面才会边跑边跟着更新
      const early = earlyDeltas.get(id)
      if (early !== undefined) {
        earlyDeltas.delete(id)
        tool.output = tail(early)
        tool.running = true
      }
    },
    /**
     * 工具前钩子到了：这个调用真的开始跑了，从现在起计时。同一条回复里的几个调用会排队（前一个不能并行的跑完才轮到下一个），
     * 从报出调用时算会把排队也算进去：读一个文件排在 5 秒的命令后面就显示 5 秒（用户 2026-11-27 截图）。
     * 返回 true 表示改了开始时间，要推一次给页面
     */
    started(id: string) {
      const t = toolsById.get(id)
      if (!t || !toolStart?.has(t)) return false
      const now = Date.now()
      toolStart.set(t, now)
      t.startedAt = now
      return true
    },
    /** 返回补上结果的那一行：调用方接着看它是不是面板工具又没调成 */
    result(ev: Extract<CliEvent, { type: 'tool_result' }>) {
      // 工具的输出晚于调用到达，补到对应的那一行上
      const t = toolsById.get(ev.id)
      if (t) {
        // 面板代答（查找、校验）走的是钩子拒绝，CLI 报成出错：内容其实是结果，按正常输出显示（用户 2026-11-27 截图里标红）
        const served = ev.failed && ev.output ? servedResult(ev.output, denyMark) : undefined
        if (served !== undefined) t.output = served
        else if (ev.output) t.output = ev.output
        if (ev.failed && served === undefined) t.failed = true
        if (ev.exitCode !== undefined) t.exitCode = ev.exitCode
        if (ev.patch) t.input = ev.patch
        if (ev.detail !== undefined) t.detail = ev.detail
        delete t.running
        endTool(t)
      }
      return t
    },
    delta(ev: Extract<CliEvent, { type: 'tool_delta' }>) {
      const t = toolsById.get(ev.id)
      // 快照是到目前为止的全部输出（Pi 每次都给完整的一段），直接替换；其余是新增的一段，接在后面
      if (t) {
        t.output = ev.snapshot ? tail(ev.text) : tail((t.output ?? '') + ev.text)
        // 有输出在更新说明还在跑：CLI 的调用事件没带这个标记时也要让界面边跑边显示。
        // 已经有 ms 的是跑完的调用（迟到的增量），不能再标回运行中，否则会一直转圈
        if (t.output && t.ms === undefined) t.running = true
      } else {
        // 工具行还没建：先攒着（快照直接替换，增量接在后面），等 tool 事件到达时补上
        const prev = ev.snapshot ? '' : (earlyDeltas.get(ev.id) ?? '')
        earlyDeltas.set(ev.id, tail(prev + ev.text))
      }
    },
  }
}
