import type { Agent, Project, Task } from '../../shared/schema.ts'
import type { AgentCall } from '../../shared/engine/host.ts'
import type { CliDefinition } from '../../shared/clis.ts'
import type { HooksData } from '../../shared/hooks/defs.ts'
import { BUILTIN_HOOKS, builtinOn, type HookTier } from '../../shared/hooks/builtins.ts'
import { supportedEvents } from '../../shared/hooks/index.ts'
import { parentModeOf } from '../../shared/parent-modes/index.ts'
import { knownVersion } from '../detect.ts'
import { readHooks } from './store.ts'

/**
 * 这次调用里内置钩子开没开。装钩子（dispatch.ts）和写提示词（server/exec/run-setup.ts）都问这里：
 * 以前提示词不看开关，全能对话关着搜索守卫、规范里却照写「面板强制：不合规范的会被退回」（2026-12-23）
 */
interface EnabledCtx {
  task: Pick<Task, 'parentTaskId'>
  agent: Partial<Pick<Agent, 'parentMode'>>
  project: Pick<Project, 'id'>
  call: Pick<AgentCall, 'orch'>
}

/**
 * 某个内置钩子开没开：按项目 → 全局 → 档位取开关，再去掉父对话模式关掉的。
 * 全能对话（shared/parent-modes）关掉引导模型怎么干活的钩子，只留安全类守卫；它派出的子任务、子对话照常。
 * boost：弱模型的扶持，只在落到全局档位时往严里推
 */
export function builtinEnabled(c: EnabledCtx, data: HooksData, boost?: HookTier): (id: string) => boolean {
  const off = c.task.parentTaskId || c.call.orch?.helper ? [] : parentModeOf(c.agent).hooksOff
  return (id) =>
    !off.includes(id) &&
    builtinOn(
      data,
      BUILTIN_HOOKS.find((h) => h.id === id)!,
      c.project.id,
      boost,
    )
}

/**
 * 搜索守卫（search-spec-guard）这次真的会拦吗：开关开着，这个 CLI 装得上工具前钩子，也没在设置里按 CLI 关掉这个事件。
 * 不看弱模型的扶持：它在最低档就开着，扶持只会往严里推。压缩、审查这类操作自己不装钩子，但系统提示词要和平时一样，
 * 换了一句整段缓存就不命中，所以按这个对话平时的情况算
 */
export async function searchGuardOn(
  c: EnabledCtx & { call: Pick<AgentCall, 'orch' | 'op'>; def: Pick<CliDefinition, 'id' | 'hooks' | 'mcp'> },
): Promise<boolean> {
  const data = await readHooks()
  return (
    !!(c.call.orch || c.call.op) &&
    !!c.def.mcp &&
    supportedEvents(c.def.hooks, knownVersion(c.def.id)).includes('tool.before') &&
    !data.cliOff[c.def.id]?.includes('tool.before') &&
    builtinEnabled(c, data)('search-spec-guard')
  )
}
