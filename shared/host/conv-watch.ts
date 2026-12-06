// 对话之间的等待（ADR 0098）：子对话登记「等别的对话到某个状态」、撤掉。从 conversation.ts 分出来（小接口满了按能力再拆一个）
import type { ConvWaitRequest } from '../conv-watch/index.ts'

type Result = Promise<{ ok: boolean; info: string }>

/** Orchestra 里的那部分：message_parent 的 wait、wait_cancel 走它 */
export interface OrchConvWatch {
  /** 登记或撤掉；面板盯着对方的状态，到了叫醒它（server/tasks/conv-watch.ts） */
  waitFor?: (req: ConvWaitRequest, signal?: AbortSignal) => Result
}

/** EngineHost 里的那部分：只有子对话有 */
export interface ConvWatchHost {
  convWait?: (req: ConvWaitRequest, signal?: AbortSignal) => Result
}
