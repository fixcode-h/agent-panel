/**
 * 补充（插话）排着时，什么时候值得为它停下正在执行的命令。
 *
 * 只有「这一批工具跑完才会取补充」的 CLI（Pi 这种）才需要停下命令（见 rpc.redirect）。
 * 原来只要有一条命令超过 8 秒就无条件停，`git worktree list`、`rg` 这种只读命令也被打断重跑：
 * 用户发一条消息，正在读的代码就白读了。只读命令应当等它自然跑完（Pi 跑完这批工具就会取补充），
 * 只有真卡住的才按更长的阈值兜底停下；会改文件、装依赖、跑测试这些命令才按短阈值打断。
 */

import { readOnlyCommand } from '../../shared/shell/read-only.ts'

/** 还在跑的命令：怎么判读、从什么时候开始 */
export interface RunningCommand {
  /** 工具调用的类别：只关心 run（命令） */
  kind: string
  /** 命令原文 */
  label: string
  /** 开始的时间戳（毫秒） */
  startedAt: number
}

/** 两个阈值：普通命令跑这么久就停；只读命令等它自然跑完，卡住了才在这么久之后停 */
export interface RedirectLimits {
  command: number
  readOnly: number
}

/**
 * 补充排着时还要等多久才停下命令，`undefined` 表示不用计时（没有可停的命令）。
 * 返回 0 或负数表示现在就停。
 */
export function redirectWait(commands: RunningCommand[], now: number, limits: RedirectLimits): number | undefined {
  const run = commands.filter((x) => x.kind === 'run')
  if (!run.length) return undefined
  const deadline = Math.min(
    ...run.map((x) => x.startedAt + (readOnlyCommand(x.label) ? limits.readOnly : limits.command)),
  )
  return deadline - now
}

/**
 * 补充排在正在执行的命令后面、命令跑了这么久还没完：停下命令让 CLI 马上处理补充（见 rpc.redirect）。
 * 会改文件、装依赖、跑测试的命令按这个阈值打断；只读命令（ls、rg、git log、git worktree list）
 * 跑完这批工具就会被取走，等它自然结束，真卡住了才按 REDIRECT_READONLY_AFTER_MS 兜底（见 redirectWait）
 */
// 测试用环境变量缩短，免得端到端测试真的等
const REDIRECT_AFTER_MS = Number(process.env.AGENT_PANEL_REDIRECT_MS) || 8000
/** 只读命令卡住时的兜底：比普通命令宽得多，让读代码、看历史的命令先跑完 */
const REDIRECT_READONLY_AFTER_MS =
  Number(process.env.AGENT_PANEL_REDIRECT_READONLY_MS) || Math.max(REDIRECT_AFTER_MS * 5, 40_000)
/** runner 用的两个阈值（以前写在 runner.ts 里） */
export const REDIRECT_LIMITS: RedirectLimits = { command: REDIRECT_AFTER_MS, readOnly: REDIRECT_READONLY_AFTER_MS }
/** 停下命令后跟补充一起交给模型的说明 */
export const REDIRECT_NOTE =
  '（面板说明：用户在你执行命令时发来了下面的消息。为了马上回应，刚才还在执行的命令已被中断：这条命令已经取消，它的输出不完整，不要当成结果使用。先回应用户；之后如果还需要那条命令的结果，重新执行。需要等待的命令（sleep、轮询 CI、长时间的测试或编译）不要在前台阻塞，用后台命令执行或直接告诉用户你在等什么。）'
