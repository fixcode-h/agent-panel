import { liftTaskFiles } from './lift-tasks.ts'
import { t } from '../../shared/i18n.ts'
import type { Migration } from './index.ts'

/**
 * 对话里记下的授权收进 task.grants（重构设计 2026-12-18 第 4.1 节）：旧的 `allowRules`（规则键的数组）、
 * `remotePush` / `remotePushAt`（推送授权的回答和时间）三个字段并成 `grants.rules`，每条带时间。
 * 旧规则没记时间，at 留空：撤回消息时按「在撤回点之后」处理，下一轮重新问一次。
 * 改完旧字段删掉，重复跑时没有旧字段的不动；已经有 grants 的（跑到一半重跑）在它后面补，不重复加
 */
export function liftGrants(raw: Record<string, unknown>): boolean {
  if (!('allowRules' in raw) && !('remotePush' in raw) && !('remotePushAt' in raw)) return false
  const old = (raw.grants as { rules?: unknown } | undefined)?.rules
  const rules: { rule: string; at: string; denied?: boolean }[] = Array.isArray(old) ? [...old] : []
  const has = (rule: string) => rules.some((g) => g?.rule === rule)
  for (const r of Array.isArray(raw.allowRules) ? raw.allowRules : [])
    if (typeof r === 'string' && r && !has(r)) rules.push({ rule: r, at: '' })
  if ((raw.remotePush === 'allowed' || raw.remotePush === 'denied') && !has('push:remote'))
    rules.push({
      rule: 'push:remote',
      at: typeof raw.remotePushAt === 'string' ? raw.remotePushAt : '',
      ...(raw.remotePush === 'denied' ? { denied: true } : {}),
    })
  delete raw.allowRules // delete-ok: 任务文件的原样 JSON，迁移时去掉旧字段
  delete raw.remotePush // delete-ok: 同上
  delete raw.remotePushAt // delete-ok: 同上
  raw.grants = { rules }
  return true
}

export const taskGrants: Migration = {
  version: 23,
  name: 'task-grants',
  older: () => t('对话里点过的「一直允许」和推送授权：旧版本看不到，会重新问你'),
  async run(ctx) {
    const n = await liftTaskFiles(ctx, liftGrants)
    if (n) ctx.log(`${n} 个对话的放行规则和推送授权收进了 grants`)
  },
}
