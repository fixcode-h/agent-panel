/**
 * 后台命令在工具里等结果（ADR 0067 第 5 节、ADR 0103「长命令面板跑、Agent 等到结果」）。
 * 以前 request_build / run_background 交出去就返回，模型先写一段过程话结束这一轮，结果再推一封信把它叫醒，
 * 中间还会一遍遍查进度：每次都是带着整份上下文的一次请求（2026-11-29 实跑分析 3.1、2026-12-11 实跑导出空转 12 轮）。
 * 现在默认在工具里一直等到结果：期间跑完的直接放进工具返回、不再推信；到上限、可能卡住、来了新消息时提前返回并写清下一步
 */
import { bgJobIds, bgResultHead } from '../panel-tools.ts'
import { fmtDuration } from '../duration.ts'
import type { InlineWaitResult } from '../host/inline-jobs.ts'

/** 没说等多久的调用方（自建工具交给后台跑的这类）在工具里等多久（用户 2026-11-29 定 30 秒） */
export const INLINE_JOB_WAIT_MS = 30_000
/**
 * run_background / request_build / check_background 一次最多等多久：要短于 CLI 一次工具调用的超时
 * （Claude Code 放宽到 30 分钟），等待期间面板发进度通知保活（server/ask-mcp.ts）
 */
export const LONG_JOB_WAIT_MS = 25 * 60_000
/** CLI 没带进度令牌时一次最多等这么久：Claude Code 对 MCP 工具 300 秒没有回应也没有进度就掐断，留一分钟余量 */
export const LONG_JOB_WAIT_NO_PROGRESS_MS = 240_000

/** 交出去那句里「结果会推回、先去做别的」的话：在工具里等过以后不再对，换成这次等待的结论 */
const HANDOFF_TAIL = /。面板盯着它直到真正结束[^\n]*|(?<=。)结果会推回给你[^\n]*不要另外跑编译。/

/** 提前返回时接在后面的那句：写清命令还在跑、下一步怎么调 */
function stopNote(r: InlineWaitResult, waitedMs: number, left: string[]) {
  const ids = left.join('、')
  const again = `调用 check_background（id 写 ${left[0]}）接着等`
  if (r.stop?.why === 'notice') return `${r.stop.note}\n它没问题就${again}，不用结束这一轮。`
  if (r.stop?.why === 'message')
    return `有新消息要你先处理（用户的话会直接交给你；没有收到就调用 read_user_notes 取）：${ids} 还在跑，处理完再${again}，或结束这一轮等结果推回。`
  return `在工具里等了 ${fmtDuration(waitedMs)}，${ids} 还没跑完：${again}，不用结束这一轮；确实有别的事就先做，结果出来会推回给你。`
}

/**
 * 交出去以后的工具返回：没等（waitedMs 为 0）时原样；跑完的接在后面（带结果段的开头，界面按它收掉那一行的转圈）。
 * 全部跑完时只留交出去的那一句（界面按它认编号）：「结果会推回给你、不要干等」、计划步骤挂上等待这些话都已经不对了
 */
export function inlineJobInfo(info: string, r: InlineWaitResult, waitedMs = 0) {
  const { done } = r
  const ids = bgJobIds(info)
  const left = ids.filter((id) => !done.some((d) => d.id === id))
  const results = done.map((d) => `${bgResultHead(d.id)}${d.text}`).join('\n\n')
  if (ids.length && !left.length) {
    const first =
      /已申请编译（[^\n]*?），编号 [0-9a-f、]+。/.exec(info)?.[0] ??
      /已放到后台（编号 [0-9a-f]{8}）/.exec(info)?.[0]?.concat('。') ??
      info.split('\n')[0]
    return `${first}面板在工具里等到了结果：\n\n${results}`
  }
  if (!r.stop) return done.length ? `${info}\n\n${results}` : info
  return [info.replace(HANDOFF_TAIL, (m) => (m.startsWith('。') ? '。' : '')), results, stopNote(r, waitedMs, left)]
    .filter(Boolean)
    .join('\n\n')
}

/** 交出去的工具返回里要等的编号（常驻服务没有「已放到后台（编号…）」那句，自然不等） */
export const inlineWaitIds = (info: string) => bgJobIds(info)

/** check_background 转成等待后的返回：跑完的给结果，没跑完的写清下一步 */
export function waitedJobsText(ids: string[], r: InlineWaitResult, waitedMs: number) {
  const left = ids.filter((id) => !r.done.some((d) => d.id === id))
  const results = r.done.map((d) => `${bgResultHead(d.id)}${d.text}`).join('\n\n')
  return [results, left.length ? stopNote(r, waitedMs, left) : ''].filter(Boolean).join('\n\n')
}
