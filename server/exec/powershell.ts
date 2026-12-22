/**
 * 跑一段 PowerShell：用 -EncodedCommand 传，多行脚本、引号、中文都原样过去
 * （-Command 传多行时换行会被换成空格，见 process.ts 的 oneLineArgs）。输出固定按 UTF-8 收。
 */
import { homedir } from 'node:os'
import { childEnv, runProcess } from './process.ts'

const HEAD = "$ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.Encoding]::UTF8;\n"

export async function runPowerShell(
  script: string,
  o: { env?: { key: string; value: string }[]; stdin?: string; timeoutMs?: number; cwd?: string } = {},
) {
  const lines: string[] = []
  const r = await runProcess({
    command: 'powershell.exe',
    args: [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-EncodedCommand',
      Buffer.from(HEAD + script, 'utf16le').toString('base64'),
    ],
    cwd: o.cwd ?? homedir(),
    env: childEnv(o.env ?? []),
    stdin: o.stdin,
    timeoutMs: o.timeoutMs ?? 30_000,
    onLine: (l) => lines.push(l),
  })
  return { ...r, stdout: lines.join('\n') }
}
