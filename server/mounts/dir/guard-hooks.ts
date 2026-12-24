/**
 * 自动保护要写进一个 Agent 的钩子（ADR 0115）。Claude Code 的 hooks/hooks.json（./layouts.ts）和 Codex 的 config.toml
 * （../pointers/hook-tables.ts）写法不同，内容是同一份。勾了任意一个保护就三个事件写齐，具体做哪些由面板按勾选决定：
 * 改勾选不改钩子，Codex 不用再信任一次
 */
import type { CliDefinition } from '../../../shared/clis.ts'
import { GUARD_EVENTS, HOOK_TIMEOUT_S } from '../../../shared/external/hook.ts'
import { toolMatcher } from '../../../shared/hooks/index.ts'
import type { GuardHooks } from '../../../shared/mounts/pointer-schema.ts'
import { nativeEvents } from '../edit/strays.ts'
import { hookCommand } from './paths.ts'

export interface GuardHook {
  /** 原生事件名 */
  event: string
  /** 只对这几个工具触发；不分工具的事件没有 */
  matcher?: string
  command: string
  /** 秒 */
  timeout: number
}

export function guardHooks(def: CliDefinition, events: GuardHooks): GuardHook[] {
  // 只管改文件和跑命令的工具：每触发一次就要起一个 node，读文件、搜索不该跟着变慢
  const matcher = def.hooks ? toolMatcher(def.hooks, ['edit', 'shell']) : ''
  return GUARD_EVENTS.flatMap((ev) => {
    const e = events[ev]
    if (!e) return []
    return nativeEvents(e).map((event) => ({
      event,
      ...(e.matcher && matcher && { matcher }),
      command: hookCommand(def.id, ev),
      timeout: HOOK_TIMEOUT_S,
    }))
  })
}
