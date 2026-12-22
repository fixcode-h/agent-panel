/**
 * 找「同名、正在运行、却不归名单管」的程序：名单按完整路径认，同一个程序在电脑上常常不止一份
 * （终端里装的 claude.exe、桌面版自带的 claude.exe），漏了哪份那份就在直接上网，页面要提醒。
 */
import { coversExe, matchPath } from './capture-config.ts'
import type { AppProxyConfig, ProgramFile } from './schema.ts'

export interface Proc {
  id: number
  parent: number
  /** 启动时间，毫秒：父进程退出后它的编号会给别人用，比它晚启动的不是真的父进程 */
  at: number
  /** 看不到路径的（别的用户的、系统的）是空串 */
  exe: string
  name?: string
}

/** 谁都在用的运行环境：同名说明不了是同一个程序 */
const COMMON =
  /^(node|bun|deno|python[\d.]*|pythonw|java|javaw|electron|dotnet|cmd|powershell|pwsh|git|ssh|curl|app|launcher|update|helper)(\.exe)?$/i

const base = (p: string) => (p.split(/[\\/]/).pop() ?? '').toLowerCase()

export function findStrays(
  config: Pick<AppProxyConfig, 'programs' | 'ignored'>,
  procs: Proc[],
): Record<string, ProgramFile['strays']> {
  const byId = new Map(procs.map((p) => [p.id, p]))
  const owner = (exe: string) => config.programs.find((a) => exe && coversExe(a.exe, exe))
  /** 从名单里的程序启动的：带着子程序一起接管了 */
  const inherited = (p: Proc) => {
    const seen = new Set([p.id])
    for (let c = p; ;) {
      const up = byId.get(c.parent)
      if (!up || seen.has(up.id) || up.at > c.at) return false
      if (owner(up.exe)?.children) return true
      seen.add(up.id)
      c = up
    }
  }
  const out: Record<string, ProgramFile['strays']> = {}
  const done = new Set(config.ignored.map((x) => x.toLowerCase()))
  for (const p of procs) {
    const name = base(p.exe)
    if (!name || COMMON.test(name)) continue
    const like = config.programs.find((a) => base(a.exe) === name)
    const key = matchPath(p.exe).toLowerCase()
    if (!like || done.has(key) || owner(p.exe) || inherited(p)) continue
    done.add(key)
    ;(out[like.id] ??= []).push({ exe: p.exe, name: p.name?.trim() || like.name })
  }
  return out
}
