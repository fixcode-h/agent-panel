// EngineHost / Orchestra 里「等这个对话名下没出结果的异步项」的那部分（wait_results，ADR 0103 第 3.3 节）。
// 单独成小接口，不往 InlineJobsHost / BuildHost 上加成员（重构文档第 5 条）
import type { InlineWaitResult, JobWait } from './inline-jobs.ts'

/** 一个还没出结果的异步项：后台命令、编译、等别的对话到某状态…… */
export interface PendingItem {
  id: string
  /** 来源：background（后台命令、编译）、conv（等别的对话到某状态）…… */
  kind: string
  /** 给 Agent 看的名字（命令名、「等 xx 做完」） */
  title: string
}

export interface PendingWaitResult extends InlineWaitResult {
  /** 这次等的那几项（出了结果的按它认来源） */
  waited: PendingItem[]
  /** 等待结束后这个对话名下还没出结果的项 */
  left: PendingItem[]
}

export interface PendingWaitOptions extends JobWait {
  /** 调用方自己不等了（同时在等的子任务先做完了）：带着已经等到的正常返回 */
  cancel?: AbortSignal
  /** 没有要等的项也挂着等打断：同时在等子任务时用，用户发消息时两边一起返回 */
  hold?: boolean
}

export interface PendingHost {
  /**
   * 在工具里等这个对话名下没出结果的项（ids 为空等全部），出一个回一个（几秒内一起出的合成一次）；
   * 期间出的结果直接交回、不再推信，没出的照常在出结果时推回，或者再等一次
   */
  awaitPending?: (ids: string[], o: PendingWaitOptions) => Promise<PendingWaitResult>
}

/** Orchestra 里等结果的那部分 */
export interface OrchPending {
  /** 同 PendingHost.awaitPending：期间让出 API 名额、不算空闲卡住。这里不能等（没有这项能力）时马上返回空结果 */
  waitPending(ids: string[], o: PendingWaitOptions): Promise<PendingWaitResult>
}
