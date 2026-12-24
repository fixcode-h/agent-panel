/** 读写 Windows 注册表：经系统自带的 reg.exe，参数一个个传，不拼命令行 */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { capture } from './process.ts'

/** 单测换成假的 */
export type RunReg = (args: string[]) => Promise<{ code: number | null; stdout: string; spawnError?: string }>
export const runReg: RunReg = (args) => capture('reg', args, homedir(), process.env, 5000)

/** reg query 的一个值：REG_DWORD 转成数字，别的原样（REG_BINARY 是一串十六进制） */
export function parseRegValue(out: string, name: string): string | number | undefined {
  const m = out.match(new RegExp(`^\\s*${name}\\s+REG_(\\w+)\\s+(.*)$`, 'mi'))
  if (!m) return undefined
  const v = m[2].trim()
  return m[1].toUpperCase() === 'DWORD' ? Number.parseInt(v, 16) : v
}

/**
 * 读一个可能带中文的字符串值（路径）。不用 reg query：它按系统的代码页输出（中文 Windows 是 GBK），
 * 面板按 UTF-8 收，中文路径会变成乱码；reg export 写出来的文件固定是 UTF-16。没有这个键或这个值时是 undefined
 */
export async function readRegText(reg: RunReg, key: string, name: string): Promise<string | undefined> {
  const dir = await mkdtemp(path.join(tmpdir(), 'agent-panel-reg-'))
  try {
    const file = path.join(dir, 'key.reg')
    const r = await reg(['export', key, file, '/y'])
    if (r.spawnError) throw new Error(r.spawnError)
    if (r.code !== 0) return undefined
    const text = await readFile(file, 'utf16le')
    const m = text.match(new RegExp(`^"${name}"="((?:[^"\\\\]|\\\\.)*)"`, 'mi'))
    return m?.[1].replace(/\\(.)/g, '$1')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
