/**
 * 这一轮选的权限档位对自动放行的影响：CLI 自己跑的命令（server/exec/run-events.ts）和交给后台的命令（./background.ts）
 * 都按这一份，只看 CLI 定义里档位的字段（autoAllow、askWrites），不看是哪个 CLI、哪个 id
 */
import type { CliDefinition } from '../../shared/clis.ts'

export interface GrantMode {
  /** 不确认的那一档（autoAllow）的名字：CLI 仍然发来的确认直接允许；不是这一档时为空 */
  skipAll: string
  /** 只放行只读命令的那一档（askWrites）的名字：别的命令都弹卡；不是这一档时为空 */
  askWrites: string
}

/** 评审的内置角色：派出去的评审子任务、全能对话开的评审子对话 */
const REVIEW_ORIGINS = new Set(['builtin:reviewer', 'builtin:solo-reviewer']) // 模块状态：常量，加载后不改

/**
 * 派出去的评审照默认规则：它常要跑测试、脚本来核对，每条都弹卡会让子对话停在那里等人（用户 2026-12-21 去掉的正是这种卡），
 * 评审角色改文件、提交另有只读身份守卫拦（server/hooks/dispatch.ts）。用户直接和评审角色对话时不算派出去的
 */
export function dispatchedReview(origin: string, o: { step: string; parentTaskId?: string }): boolean {
  return REVIEW_ORIGINS.has(origin) && !!(o.step || o.parentTaskId)
}

export function grantMode(def: Pick<CliDefinition, 'permissions'>, permission: string, review: boolean): GrantMode {
  const p = def.permissions.find((x) => x.id === permission)
  return {
    skipAll: p?.autoAllow ? p.label : '',
    askWrites: p?.askWrites && !review ? p.label : '',
  }
}
