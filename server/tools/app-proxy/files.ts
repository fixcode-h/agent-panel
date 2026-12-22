/**
 * 名单里的程序文件还在不在，有没有同名的另一份正在跑却没归名单管。
 * 要起一次 PowerShell，所以只在有人看着页面时查（打开页面、改了名单、开着页面时隔几分钟）
 */
import { readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { matchPath } from '../../../shared/tools/app-proxy/capture-config.ts'
import type { ProgramFile } from '../../../shared/tools/app-proxy/schema.ts'
import { findStrays } from '../../../shared/tools/app-proxy/strays.ts'
import { appExists, readProcs } from './apps.ts'
import { push, rt } from './state.ts'
import { loadConfig, patchConfig } from './store.ts'

/** 程序更新后版本号文件夹换了：按带 * 的路径找现在的那一份，有几份时要最新的 */
export function currentExe(exe: string): string {
  if (appExists(exe)) return exe
  const pattern = matchPath(exe)
  if (!pattern.includes('*')) return ''
  const [root = '', ...parts] = pattern.split('\\')
  let dirs = [root + path.sep]
  for (const part of parts.slice(0, -1)) {
    if (!part.includes('*')) {
      dirs = dirs.map((d) => path.join(d, part))
      continue
    }
    const re = new RegExp(
      `^${part
        .split('*')
        .map((s) => s.replace(/[\\^$.+?()[\]{}|]/g, '\\$&'))
        .join('.*')}$`,
      'i',
    )
    dirs = dirs.flatMap((d) => {
      try {
        return readdirSync(d, { withFileTypes: true })
          .filter((e) => e.isDirectory() && re.test(e.name))
          .map((e) => path.join(d, e.name))
      } catch {
        // 上级文件夹整个没了，或者没权限看
        return []
      }
    })
  }
  const time = (f: string) => statSync(f, { throwIfNoEntry: false })?.mtimeMs ?? 0
  return (
    dirs
      .map((d) => path.join(d, parts.at(-1)!))
      .filter((f) => time(f) > 0)
      .sort((a, b) => time(b) - time(a))[0] ?? ''
  )
}

// 模块状态：会话，上次查的时间
let lookedAt = 0

export async function lookFiles(maxAge = 0) {
  if (Date.now() - lookedAt < maxAge) return
  lookedAt = Date.now()
  const { programs } = await loadConfig()
  const now = new Map(programs.map((a) => [a.id, currentExe(a.exe)]))
  const moved = programs.filter((a) => now.get(a.id) && now.get(a.id) !== a.exe)
  // 只是换了版本号文件夹：接管按带 * 的路径认，一直有效，这里只把页面上写的路径改成现在的
  if (moved.length)
    await patchConfig((c) => {
      for (const a of c.programs) if (moved.some((m) => m.id === a.id)) a.exe = now.get(a.id)!
    })
  const config = await loadConfig()
  const strays = config.programs.length ? findStrays(config, (await readProcs(config.programs)) ?? []) : {}
  const files = new Map<string, ProgramFile>()
  for (const a of config.programs) {
    const f = { missing: now.has(a.id) && !now.get(a.id), strays: strays[a.id] ?? [] }
    if (f.missing || f.strays.length) files.set(a.id, f)
  }
  const same = JSON.stringify([...files]) === JSON.stringify([...rt.files])
  rt.files = files
  if (!same || moved.length) push()
}
