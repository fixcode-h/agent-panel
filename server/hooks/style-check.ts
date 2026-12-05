import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import type { HookFacts } from '../../shared/hooks/index.ts'
import { editAddedByFile } from '../../shared/knowledge/module-entry.ts'
import { runStyleChecks, styleCheckText, STYLE_CHECKS } from '../../shared/code/style-checks.ts'
import { taskMap } from '../runtime/task-state.ts'
import { taskLog } from '../tasks/log.ts'

/**
 * 内置钩子「改代码时做风格检查」（code-style-check）：改文件的工具前，按 shared/code/style-checks.ts 的检查表
 * 看这次要新增的行，不符合代码风格技能的补一句提醒。只提醒不拦；同一条（检查 + 文件 + 对象）一个对话只提醒一次，
 * 上下文压缩后清掉记录（提醒已经不在上下文里了）
 */

const told = taskMap<Set<string>>('hooks.style-check 提醒过的风格问题') // 运行时（task-state 登记，对话删掉时跟着清）：重启后最多再提醒一次

export function forgetStyleChecks(taskId: string) {
  told.delete(taskId)
}

/** 太大的文件不读（生成的、打包的），只看新增的行 */
const MAX_BYTES = 512 * 1024

async function readSmall(abs: string): Promise<string> {
  try {
    if ((await stat(abs)).size > MAX_BYTES) return ''
    return await readFile(abs, 'utf8')
  } catch {
    return ''
  }
}

export function styleCheck(c: { taskId: string; cwd: string }) {
  const relOf = (p: string) => {
    const r = path.relative(c.cwd, path.resolve(c.cwd, p))
    return r.startsWith('..') || path.isAbsolute(r) ? p.replace(/\\/g, '/') : r.replace(/\\/g, '/')
  }
  return {
    /** 工具前：返回要补给模型的说明，没有就是空串 */
    async before(facts: HookFacts): Promise<string> {
      const tool = facts.tool
      if (tool?.kind !== 'edit') return ''
      const parts = editAddedByFile(tool.input, tool.paths[0] ?? tool.path).filter(
        (p) => p.added.length && STYLE_CHECKS.some((s) => s.file.test(p.path)),
      )
      if (!parts.length) return ''
      const seen = told.get(c.taskId) ?? new Set<string>()
      told.set(c.taskId, seen)
      const out: string[] = []
      for (const p of parts) {
        const file = relOf(p.path)
        const before = await readSmall(path.resolve(c.cwd, p.path))
        const fresh = runStyleChecks(file, { added: p.added, before }).filter((f) => !seen.has(`${file}|${f.key}`))
        for (const f of fresh) seen.add(`${file}|${f.key}`)
        const text = styleCheckText(file, fresh)
        if (text) out.push(text)
      }
      if (out.length) taskLog(c.taskId, '代码风格提醒', { files: parts.length, chars: out.join('').length })
      return out.join('\n\n')
    },
  }
}
