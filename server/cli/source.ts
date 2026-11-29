import { existsSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { capture, childEnv } from '../exec/process.ts'
import { getCli, type CliDefinition } from '../../shared/clis.ts'
import { registerDefaultCommand } from '../../shared/settings.ts'

const isWin = process.platform === 'win32'
// 测试时换成假的 npm
export const NPM = process.env.AGENT_PANEL_NPM || 'npm'

/**
 * CLI 是怎么装的：npm 全局包、Claude Code 官方安装脚本（原生版）、Homebrew，或者其他方式。
 * 更新和卸载要用对应的方式，否则 npm 装了新版本，PATH 里先找到的还是旧的那个。
 */
export type CliSource = 'npm' | 'native' | 'brew' | 'other'

/** 和启动 CLI 时一样按 PATH（Windows 还有 PATHEXT）找到实际会运行的文件 */
export function resolveCommand(command: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const isFile = (p: string) => {
    try {
      return statSync(p).isFile()
    } catch {
      return false
    }
  }
  const exts = isWin ? (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : ['']
  const withExt = (p: string) =>
    isWin && path.extname(p) ? [p, ...exts.map((e) => p + e)] : exts.map((e) => p + e.toLowerCase())
  if (command.includes('/') || command.includes('\\')) return withExt(command).find(isFile)
  const dirs = (env.PATH || env.Path || '').split(path.delimiter).filter(Boolean)
  // Windows 先找当前目录以外的 PATH；和 cross-spawn 一样，同一个目录里按 PATHEXT 的顺序
  for (const d of dirs) {
    const hit = withExt(path.join(d.replace(/^"|"$/g, ''), command)).find(isFile)
    if (hit) return hit
  }
  return undefined
}

let npmBinCache: { at: number; dir?: string } | undefined // 模块状态：缓存，丢了重算
/** npm 全局安装的命令放在哪个目录：Windows 是 prefix 本身，其他系统是 prefix/bin */
export async function npmGlobalBin() {
  if (npmBinCache && Date.now() - npmBinCache.at < 10 * 60_000) return npmBinCache.dir
  const r = await capture(NPM, ['prefix', '-g'], homedir(), childEnv([]), 15_000)
  const prefix = r.code === 0 ? r.stdout.trim().split('\n').at(-1)?.trim() : undefined
  const dir = prefix ? (isWin ? prefix : path.join(prefix, 'bin')) : undefined
  npmBinCache = { at: Date.now(), dir }
  return dir
}

const same = (a: string, b: string) => (isWin ? a.toLowerCase() === b.toLowerCase() : a === b)
const real = (p: string) => {
  try {
    return realpathSync(p)
  } catch {
    return p
  }
}

/** 定义里的原生版位置展开成完整路径（~ 换成用户目录）；没有原生安装方式的 CLI 返回 undefined */
export function nativeOf(def: Pick<CliDefinition, 'native'> | undefined) {
  if (!def?.native) return undefined
  const home = (p: string) => (p === '~' || p.startsWith('~/') ? path.join(homedir(), p.slice(2)) : p)
  const bin = home(def.native.bin)
  return { bin: isWin && !path.extname(bin) ? `${bin}.exe` : bin, data: def.native.data ? home(def.native.data) : '' }
}

let nativeCache = new Map<string, { at: number; path?: string }>() // 模块状态：缓存，丢了重查
/** 装好了的原生版命令（文件存在才算）；结果缓存几秒：cliSettings 每次调用都会问 */
export function nativeCommand(cliId: string): string | undefined {
  const hit = nativeCache.get(cliId)
  if (hit && Date.now() - hit.at < 5000) return hit.path
  const n = nativeOf(getCli(cliId))
  const found = n && existsSync(n.bin) ? n.bin : undefined
  nativeCache.set(cliId, { at: Date.now(), path: found })
  return found
}
/** 装完、卸完后马上重查 */
export const forgetNativeCommand = () => {
  nativeCache = new Map()
}
// 设置里没填可执行文件时优先用原生版（用户 2026-11-29：默认安装和识别都认原生版）
registerDefaultCommand(nativeCommand)

export async function cliSource(cliId: string, file: string | undefined): Promise<CliSource> {
  if (!file) return 'other'
  const npmBin = await npmGlobalBin()
  if (npmBin && same(path.dirname(file), npmBin)) return 'npm'
  const target = real(file)
  // 没装在 npm 的全局目录，但最后指向某个 node_modules 里的包（例如 nvm、自定义 prefix）；
  // 改名前用过的包（npmRenameFrom）也算 npm 装的，才能用 npm 的方式更新它
  const def = getCli(cliId)
  const pkgs = [def?.npmPackage, ...(def?.npmRenameFrom ?? [])].filter(Boolean) as string[]
  const normalized = target.replaceAll('\\', '/')
  if (pkgs.some((p) => normalized.includes(`/node_modules/${p}/`))) return 'npm'
  if (/[\\/](homebrew|Cellar|Caskroom|linuxbrew)[\\/]/i.test(target) || /[\\/](homebrew|linuxbrew)[\\/]/i.test(file))
    return 'brew'
  const n = nativeOf(def)
  if (n && (same(file, n.bin) || (!!n.data && target.startsWith(n.data)))) return 'native'
  return 'other'
}

/** npm 全局目录里这个包的命令（可能和 PATH 里先找到的不是同一个） */
export async function npmCommandPath(command: string) {
  const bin = await npmGlobalBin()
  if (!bin || command.includes('/') || command.includes('\\')) return undefined
  const names = isWin ? [`${command}.cmd`, `${command}.exe`] : [command]
  return names.map((n) => path.join(bin, n)).find((p) => existsSync(p))
}

/** Homebrew 里对应的包 */
export const brewName = (cliId: string) => getCli(cliId)?.brew ?? []
