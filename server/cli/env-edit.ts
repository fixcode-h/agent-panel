/**
 * 改 CLI 的 .env 配置文件：只改命中的键，注释和别的变量原样保留。
 * 从 accounts.ts 拆出来的一块（账号 / API 切换时按 CLI 定义里 format: env 的 edits 调）。
 */
import { existsSync } from 'node:fs'
import { mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import type { JsonEdit } from '../../shared/accounts.ts'
import { writeCliConfigText } from './config-write.ts'

const envLine = (key: string) => new RegExp(`^\\s*(?:export\\s+)?${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*=`)

function envValue(v: unknown) {
  const s = String(v)
  return s && /^[A-Za-z0-9_./:@%+-]*$/.test(s) ? s : JSON.stringify(s)
}

/** file 是已经展开的完整路径。没有要改的就不写：文件本来不存在时也不建一个空的出来（ADR 0104） */
export async function applyEnvEdit(file: string, e: JsonEdit) {
  const before = existsSync(file) ? await readFile(file, 'utf8') : ''
  const lines = before ? before.split(/\r?\n/) : []
  while (lines.length && lines.at(-1) === '') lines.pop()
  for (const key of e.unset)
    for (let i = lines.length - 1; i >= 0; i--) if (envLine(key).test(lines[i])) lines.splice(i, 1)
  for (const [key, value] of Object.entries(e.set)) {
    const line = `${key}=${envValue(value)}`
    const at = lines.findIndex((l) => envLine(key).test(l))
    if (at >= 0) lines[at] = line
    else lines.push(line)
  }
  const next = lines.length ? lines.join('\n').trimEnd() + '\n' : ''
  if (next === before) return
  await mkdir(path.dirname(file), { recursive: true })
  await writeCliConfigText(file, next)
}
