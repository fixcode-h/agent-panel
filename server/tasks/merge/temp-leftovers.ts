import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { tempLogLines } from '../../../shared/bug/cleanup.ts'

/** 最多列几处：够 Agent 一处处删，文件里加了上百行也不撑爆回信 */
const MAX_LINES = 20

/**
 * 改动过的文件里还留着的 [排查-…] 临时代码（带前缀的行和成对标记之间的行），每处一行「文件:行  原文」。
 * 只读不改：删由 Agent 自己做（用户 2026-11-10 定的「面板只查、不替 Agent 删」）。文档里提到这个前缀的不算
 */
export async function tempLeftovers(dir: string, files: string[]): Promise<string[]> {
  const out: string[] = []
  let more = 0
  for (const f of files.filter((x) => !x.endsWith('.md'))) {
    const body = await readFile(path.join(dir, f), 'utf8').catch(() => '')
    for (const l of tempLogLines(f, body)) {
      if (out.length < MAX_LINES) out.push(`${l.file}:${l.line}  ${l.text.trim()}`)
      else more++
    }
  }
  if (more) out.push(`……还有 ${more} 处`)
  return out
}
