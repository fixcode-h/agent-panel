import path from 'node:path'
import { DATA_FILES, readJson, writeJsonAtomic } from '../store.ts'
import { t } from '../../shared/i18n.ts'
import type { Migration } from './index.ts'

/**
 * cherry-pick 目标从一个改成多个（用户 2026-12-02 要求）：旧的 `cherryPick`（一个分支名 / 目录）换成
 * `cherryPickTargets` 里的一项，空字符串就是没设、直接去掉。已经有 cherryPickTargets 的合并进去、不重复。
 * 改完旧字段删掉，重复跑时没有旧字段的项目不动
 */
export function liftCherryPick(p: Record<string, unknown>): boolean {
  if (!('cherryPick' in p)) return false
  const old = typeof p.cherryPick === 'string' ? p.cherryPick.trim() : ''
  const list = Array.isArray(p.cherryPickTargets)
    ? p.cherryPickTargets.filter((x): x is string => typeof x === 'string' && !!x.trim())
    : []
  if (old && !list.includes(old)) list.unshift(old)
  delete p.cherryPick // delete-ok: 项目 JSON 原样对象，不是 Task
  if (list.length) p.cherryPickTargets = list
  return true
}

export const cherryPickTargets: Migration = {
  version: 15,
  name: 'cherry-pick-targets',
  older: () => t('项目的 cherry-pick 目标：旧版本当成没设'),
  async run(ctx) {
    const file = path.join(ctx.dataDir, DATA_FILES['projects.json'])
    const list = (await readJson(file).catch(() => undefined)) as Record<string, unknown>[] | undefined
    if (!Array.isArray(list)) return
    const todo = list.filter((p) => p && typeof p === 'object' && 'cherryPick' in p)
    if (!todo.length) return
    await ctx.backup(file)
    for (const p of todo) liftCherryPick(p)
    await writeJsonAtomic(file, list)
    ctx.log(`${todo.length} 个项目的 cherry-pick 目标改成列表（可以设多个）`)
  },
}
