import type { Agent } from '../../shared/schema.ts'
import { t } from '../../shared/i18n.ts'
import { pluginManifest } from './project-gate.ts'

/**
 * 插件对话类型固定的角色（清单 taskModes，插件接口 23，ADR 0096）：例如 UI 设计的对话一律用「UI 设计」角色。
 * 新建对话（界面上的、插件自己建的）都按它填 agentId，之后不能换（server/tasks/routes/actions/patch.ts）。
 * 返回 undefined 表示这类对话没有固定角色，照旧
 */
export function pluginModeRole(
  plugin: string | undefined,
  agents: Agent[],
): { agentId: string } | { error: string } | undefined {
  if (!plugin) return undefined
  const id = plugin.split('.')[0] ?? ''
  const m = pluginManifest(id)
  const mode = m?.taskModes.find((x) => x.id === plugin)
  if (!mode?.agent) return undefined
  // 插件带的角色在本机的副本按来源 builtin:<key> 认（shared/builtin/plugin-content.ts）
  const a = agents.find((x) => x.origin === `builtin:${mode.agent}`)
  if (!a || !a.enabled)
    return {
      error: t(
        '「{name}」的对话要用它自带的角色，这个角色被删掉或停用了：到设置 →「插件」里关掉再打开「{name}」装回来',
        {
          name: m?.name ?? id,
        },
      ),
    }
  return { agentId: a.id }
}

/**
 * 插件登记了对话类型的对话（清单 taskModes）：每一轮都要重新问插件拿这一轮的说明（turnNote）、轮末回调插件收口（onEnd），
 * 所以 CLI 进程不留着等下一句（保活的进程下一句直接进同一个进程，插件既拿不到新一轮也收不了口，设计一直停在「改设计中」）
 */
export function pluginTurnScoped(plugin: string | undefined) {
  if (!plugin) return false
  return !!pluginManifest(plugin.split('.')[0] ?? '')?.taskModes.some((x) => x.id === plugin)
}

/** 这类对话的角色是插件定的：换角色时拦住（只看清单有没有登记角色，不看角色还在不在） */
export function pluginRoleLocked(plugin: string | undefined) {
  if (!plugin) return false
  const m = pluginManifest(plugin.split('.')[0] ?? '')
  return !!m?.taskModes.find((x) => x.id === plugin)?.agent
}
