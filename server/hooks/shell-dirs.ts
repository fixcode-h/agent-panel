/**
 * 命令里的路径、命令跑的时候在哪个目录：守卫、P4 改前签出、每轮留底都用这一份。
 * 不引面板的数据和词典：面板外的钩子程序（server/external/hook/）也打包它
 */
import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import type { ShellCommand } from '../../shared/shell/commands.ts'

/** 按哪种系统算路径：默认是本机；危险命令守卫的单测用它在 Linux 上测 Windows 的路径 */
export interface PathOs {
  home: string
  path: typeof path.posix
}
export const here = (): PathOs => ({ home: homedir(), path })

/** 命令里的路径换成绝对路径：~ 是用户目录；Windows 上 Git Bash 的 /g/x、WSL 的 /mnt/g/x 是 G:/x */
export function resolveSearchPath(base: string, p: string, os: PathOs = here()): string {
  // $HOME、${HOME}、$env:USERPROFILE、%USERPROFILE% 也是用户目录：不换的话会被当成工作目录下的相对路径，
  // 在 ~/.claude、~/.agents/skills 里翻找就查不出来（2026-12-01 实跑）
  let q = p
    .replace(/^(?:\$\{?HOME\}?|\$env:(?:USERPROFILE|HOME)|%USERPROFILE%)(?=[\\/]|$)/i, () => os.home)
    .replace(/^~(?=[\\/]|$)/, () => os.home)
  if (os.path.sep === '\\') q = q.replace(/^\/(?:mnt\/)?([a-zA-Z])(?=\/|$)/, '$1:')
  // 只写盘符（`G:`、`/g`）是盘符根；按路径规则解析会变成那个盘的当前目录
  return os.path.resolve(base, /^[a-z]:$/i.test(q) ? `${q}\\` : q)
}

const isDir = (p: string) => {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}

/**
 * 这条命令跑的时候可能在哪些目录：前面的 cd 不一定成功（`cd x; …`）或看不出换到哪（`cd "$X"`）时，换之前的也算。
 * 一定跑到过、目录也确实在的，换得成
 */
export function dirsAt(cwd: string, x: ShellCommand, os: PathOs = here()): string[] {
  let dirs = [cwd]
  for (const { to, sure, ran } of x.cds) {
    const next = to ? dirs.map((d) => resolveSearchPath(d, to, os)) : []
    // 每次不确定的 cd 都会让可能的目录翻倍，只留前面的（最开始的目录一直在里面）
    dirs = [...new Set(next.length && (sure || (ran && next.every(isDir))) ? next : [...dirs, ...next])].slice(0, 32)
  }
  return dirs
}
