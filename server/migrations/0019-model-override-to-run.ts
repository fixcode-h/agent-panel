import { liftTaskFiles } from './lift-tasks.ts'
import { t } from '../../shared/i18n.ts'
import type { Migration } from './index.ts'

/**
 * 用角色的对话里换的模型并进对话自己的 CLI / 模型（用户 2026-12-11：角色只在开始时选，Agent、模型、强度随时能换）：
 * 旧的 `modelOverride`（失败后「换个模型重试」、额度用完自动换的）记着 { cli, model }，现在和不用角色的对话一样
 * 直接记在 task.cli / task.model 上。对话自己已经选过的不覆盖。改完旧字段删掉，重复跑时没有旧字段的不动
 */
export function liftModelOverride(raw: Record<string, unknown>): boolean {
  if (!('modelOverride' in raw)) return false
  const o = raw.modelOverride as { cli?: unknown; model?: unknown } | undefined
  delete raw.modelOverride // delete-ok: 任务文件的原样 JSON，迁移时去掉旧字段
  if (raw.mode === 'workflow' || !o || typeof o.model !== 'string' || !o.model) return true
  if (!raw.model) raw.model = o.model
  if (!raw.cli && typeof o.cli === 'string') raw.cli = o.cli
  return true
}

export const modelOverrideToRun: Migration = {
  version: 19,
  name: 'model-override-to-run',
  older: () => t('用角色的对话里中途换过的模型：旧版本可能换回角色原来的模型'),
  async run(ctx) {
    const n = await liftTaskFiles(ctx, liftModelOverride)
    if (n) ctx.log(`${n} 个对话里换过的模型并进了对话自己选的模型`)
  },
}
