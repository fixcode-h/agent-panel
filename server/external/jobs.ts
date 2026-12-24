/**
 * 面板外的调用都进这个任务箱（ADR 0114）：45 秒没做完的先回编号，之后用 panel_job 接着等。
 * 作业归会话 id，不归哪条连接。单独一个文件：更新面板前要数还在跑的，不能为此带上整个入口
 */
import type { McpResult } from '../plugins/sdk.ts'
import { JobBox, type Job } from '../plugins/mcp-endpoint/job-box.ts'

export interface JobInfo {
  tool: string
}
export type ExtJob = Job<McpResult> & JobInfo

/** 每个会话取走过的结果留几份：回包在路上断了时 Agent 靠 panel_job 还找得回来；截图一张上兆，不多留 */
const KEEP_TAKEN = 10

export const newJobBox = () => new JobBox<McpResult, JobInfo>({ prefix: 'x', keepTaken: KEEP_TAKEN })
export type ExtJobBox = ReturnType<typeof newJobBox>

export const jobBox = newJobBox() // 模块状态：运行时，面板重启就没了，那时 panel_job 说清楚「重启过，先看现状」

const running = (box: ExtJobBox, owner: string) => box.mine(owner).filter((j) => j.state === 'running')

export const hasRunning = (owner: string) => running(jobBox, owner).length > 0

/** 取消这个会话还在跑的作业 */
export function cancelJobsOf(owner: string) {
  for (const j of running(jobBox, owner)) jobBox.cancel(owner, j.id)
}

/** 更新面板前最多等多老的作业：waitIdle 自己没有上限，不筛的话一个卡住的外部作业会让面板永远更新不了 */
const BUSY_MAX_MS = 10 * 60_000

/** 正在跑的外部作业数，只算开始不到 10 分钟的 */
export const externalBusy = () => jobBox.busy(BUSY_MAX_MS)
