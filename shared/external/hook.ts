/**
 * 自动保护的钩子程序（<数据目录>/mount/hook.mjs）、写进两家配置的钩子、面板的 /api/external/hook 三边共用的约定（ADR 0115）。
 * 不引 zod、不带界面文案：钩子程序要打成单文件，改一次文件就起一次。只加不改，理由见 ./files.ts
 */
import type { GuardId } from '../mounts/guards.ts'

/**
 * 写进配置的三个面板事件。勾了任意一个自动保护就写齐，具体做哪些由面板按勾选决定：
 * 改勾选不会改钩子命令，Codex 不用重新信任一次
 */
export const GUARD_EVENTS = ['tool.before', 'tool.after', 'turn.beforeEnd'] as const
export type GuardEvent = (typeof GUARD_EVENTS)[number]

/** POST /api/external/hook 的请求体；回的是这个 CLI 要的钩子输出，不表态时是 {}。会话号在 native 里 */
export interface HookPost {
  event: GuardEvent
  /** 开会话的目录，可能是项目下面的子目录；中途 cd 到了哪在 native.cwd 里 */
  cwd: string
  /** CLI 给钩子的原样输入，用户原话和模型回复已经丢掉（CLI 定义的 hooks.dropInput 加上 prompt） */
  native: unknown
}

// 下面几个时限一层套一层，里面的必须先到点：外面先到点时，已经签出的结果会整个丢掉
/** 每个保护自己最多做多久，到点放行并写日志；同一个事件里几个同时跑 */
export const GUARD_MS: Readonly<Record<GuardId, number>> = { 'p4-open': 30_000, lessons: 5_000, verify: 45_000 }
/** 签出里一条 p4 最多等多久：先问状态再签出，两条加起来也要赶在签出的限时之内，才说得出「连不上」 */
export const GUARD_P4_MS = 12_000
/** 服务端一次最多多久 */
export const HOOK_CAP_MS = 60_000
/** 钩子程序等面板最多多久（不含前面的 hello） */
export const HOOK_POST_MS = 65_000
/** 连上先问一次 hello（./protocol.ts），这么久没回当面板没开 */
export const HOOK_HELLO_MS = 2_000
/** 写进配置的超时，单位是秒：CLI 到点会丢下钩子接着做 */
export const HOOK_TIMEOUT_S = 70
/** 面板没开时钩子程序自己跑 p4 edit 最多多久 */
export const HOOK_P4_MS = 10_000
