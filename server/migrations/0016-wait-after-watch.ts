import { liftTaskFiles } from './lift-tasks.ts'
import { t } from '../../shared/i18n.ts'
import type { Migration } from './index.ts'

/**
 * 子对话的先后依赖并进对话之间的等待（ADR 0099）：旧的 `waitAfter`（排在哪些兄弟子对话之后）换成
 * `watch.waits` 里一条 then: start、条件 done 的等待。标题从同一份数据里的对话记录取（取不到就空着，界面退回写 id）。
 * 改完旧字段删掉，重复跑时没有旧字段的不动
 */
export function liftWaitAfter(raw: Record<string, unknown>, titles: Map<string, string> = new Map()): boolean {
  if (!('waitAfter' in raw)) return false
  const ids = Array.isArray(raw.waitAfter)
    ? raw.waitAfter.filter((x): x is string => typeof x === 'string' && !!x.trim())
    : []
  delete raw.waitAfter // delete-ok: 任务文件的原样 JSON，迁移时去掉旧字段
  if (!ids.length) return true
  const at = typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString()
  const watch = (raw.watch && typeof raw.watch === 'object' ? raw.watch : {}) as { waits?: unknown[] }
  const waits = Array.isArray(watch.waits) ? watch.waits : []
  raw.watch = {
    ...watch,
    waits: [
      {
        id: `after-${at}`,
        targets: ids.slice(0, 6).map((id) => ({ id, title: titles.get(id) ?? '' })),
        until: ['done'],
        since: at,
        then: 'start',
        by: 'parent',
        state: 'waiting',
      },
      ...waits,
    ],
  }
  return true
}

export const waitAfterWatch: Migration = {
  version: 16,
  name: 'wait-after-watch',
  older: () => t('子对话之间的先后等待：旧版本不认，排队的子对话不会自己开始'),
  async run(ctx) {
    // 第一遍只记标题（返回 false 不写盘），第二遍转换
    const titles = new Map<string, string>()
    await liftTaskFiles(ctx, (raw) => {
      if (typeof raw.id === 'string' && typeof raw.title === 'string') titles.set(raw.id, raw.title)
      return false
    })
    const n = await liftTaskFiles(ctx, (raw) => liftWaitAfter(raw, titles))
    if (n) ctx.log(`${n} 个子对话的「排在别的子对话之后」换成了对话之间的等待`)
  },
}
