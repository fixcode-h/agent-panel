/** 面板外调用的各种时限和长度（ADR 0114）。放一处：它们之间有大小关系，单独改一个会互相撞上 */

/** 一次调用最多等多久，到点没做完就回编号 */
export const CAP_MS = 45_000
/** 告诉工具自己等作业时最多等多久：比 CAP_MS 短，免得工具的编号和入口的编号叠在一起 */
export const WAIT_MS = 40_000
/** 弹窗等用户多久，从弹出来那一刻算 */
export const ASK_MS = 100_000
/**
 * 比这还快回来的一律算弹不出来，回的是同意也一样：claude -p、codex exec 自己就回了 cancel，
 * Codex 从不询问又开着完全访问时自己回 accept，平时几毫秒，机器很忙时见过 237 毫秒。
 * 人要看完再点，1 秒内点不了；宁可留足余量：算少了会把没人看过的当成同意，或者对 Agent 说成「用户没有同意」
 */
export const ASK_FAST_MS = 1000
/** 前一个弹窗还没点时，后一个最多排多久：Codex 只在自己收到弹窗后才停计时，排着的时候它还在数 */
export const ASK_QUEUE_MS = 40_000
/** 已经回过编号的作业又要问用户时，等 Agent 来取结果等多久 */
export const PARK_MS = 100_000
/** 一次调用除掉弹窗时间最多多久必须回：Codex 120 秒到点会发取消，和用户按 Esc 分不清，会把作业停掉 */
export const TOTAL_MS = 100_000
/** 默认返回长度；读结构的工具照旧由自己截到 12000 */
export const TEXT_MAX = 4000
