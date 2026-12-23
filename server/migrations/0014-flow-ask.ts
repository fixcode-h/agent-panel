import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { liftFlowAsk } from '../../shared/migrations/flow-ask.ts'
import { MSG_JSONL, appendMessageLines } from '../tasks/messages-file.ts'
import { taskDirsIn } from './lift-tasks.ts'
import { t } from '../../shared/i18n.ts'
import type { Migration } from './index.ts'

/**
 * 工作流里提问关着时的「待你决定」从「面板出错」警告换成能回答的卡片（转换见 shared/migrations/flow-ask.ts）。
 * 对话文件同 id 后出现的一行盖掉前面的（messages-file.ts 的 parseMessagesJsonl），所以只追加改过的那几条，不整份重写。
 * 没有要改的不写盘
 */
export const flowAsk: Migration = {
  version: 14,
  name: 'flow-ask',
  older: () => t('工作流里「待你决定」的提问：旧版本只当普通消息显示，不能在卡片上回答'),
  async run(ctx) {
    let n = 0
    for (const dir of await taskDirsIn(path.join(ctx.dataDir, 'tasks'))) {
      for (const f of await readdir(dir)) {
        if (!f.endsWith(MSG_JSONL)) continue
        const file = path.join(dir, f)
        const text = await readFile(file, 'utf8').catch(() => '')
        // 同 id 只看最后一版：前面的版本已经被盖掉了
        const last = new Map<string, Record<string, unknown>>()
        for (const row of text.split('\n')) {
          if (!row.trim()) continue
          try {
            const m = JSON.parse(row) as Record<string, unknown>
            if (m && typeof m.id === 'string') last.set(m.id, m)
          } catch {
            // 坏行不管：读对话时会跳过
          }
        }
        const changed = [...last.values()].filter((m) => liftFlowAsk(m))
        if (!changed.length) continue
        await ctx.backup(file)
        // 文件没以换行结尾（崩溃时写了半行）：先补一个换行，新行不接在半行后面
        const lead = text.endsWith('\n') ? '' : '\n'
        await appendMessageLines(file, lead + changed.map((m) => JSON.stringify(m) + '\n').join(''))
        n += changed.length
      }
    }
    if (n) ctx.log(`${n} 条工作流「待你决定」换成了能回答的卡片`)
  },
}
