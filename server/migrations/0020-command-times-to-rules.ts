import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { t } from '../../shared/i18n.ts'
import type { Migration } from './index.ts'

/**
 * 前台命令的用时记录换成「命令在哪跑」的规则（ADR 0103 第 3.4 节）：旧的 command-times.json 每条命令只记上一次
 * { ms, at }，新的 command-rules.json 每条记最近几次 { runs: [{ ms, chars, at }] } 外加用户固定的 pin。
 * 旧记录当成一次运行带过去（学到的结论不丢），旧文件挪进备份。没有旧文件、已经有新文件的不动
 */
export function timesToRules(old: unknown): Record<string, Record<string, { runs: object[] }>> {
  const out: Record<string, Record<string, { runs: object[] }>> = {}
  if (!old || typeof old !== 'object') return out
  for (const [project, recs] of Object.entries(old as Record<string, unknown>)) {
    if (!recs || typeof recs !== 'object') continue
    for (const [key, rec] of Object.entries(recs as Record<string, { ms?: unknown; at?: unknown }>)) {
      if (typeof rec?.ms !== 'number' || !(rec.ms > 0)) continue
      ;(out[project] ??= {})[key] = { runs: [{ ms: rec.ms, chars: 0, at: typeof rec.at === 'string' ? rec.at : '' }] }
    }
  }
  return out
}

export const commandTimesToRules: Migration = {
  version: 20,
  name: 'command-times-to-rules',
  older: () => t('「命令在哪跑」学到的记录和你固定的选择：旧版本从头学'),
  async run(ctx) {
    const from = path.join(ctx.dataDir, 'command-times.json')
    const to = path.join(ctx.dataDir, 'command-rules.json')
    const old = await readFile(from, 'utf8').catch(() => '')
    if (!old) return
    const has = await readFile(to, 'utf8').catch(() => '')
    if (!has) {
      let parsed: unknown
      try {
        parsed = JSON.parse(old)
      } catch {
        parsed = undefined
      }
      const rules = timesToRules(parsed)
      await writeFile(to, JSON.stringify(rules))
      ctx.log(`${Object.values(rules).reduce((n, r) => n + Object.keys(r).length, 0)} 条命令用时记录转成了命令规则`)
    }
    await ctx.moveToBackup(from)
  },
}
