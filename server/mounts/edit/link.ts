/**
 * 技能目录里指到挂载目录的那个链接（ADR 0113）。Windows 用目录联接（不用管理员权限），别的平台用目录符号链接；
 * 建不了时（网络盘、不支持链接的文件系统）复制一份，里面放一个记号文件，靠它认出是面板放的。
 * 那个位置上已经有别的东西时一律不碰：可能是用户自己的技能。
 * 这里只有认和删，只用 Node 自带模块：清理脚本（../unmount-cli.ts）也用它。放上去在 ../pointers/links.ts
 */
import { lstat, readdir, readFile, readlink, rm, rmdir, unlink } from 'node:fs/promises'
import path from 'node:path'

/** 复制的那一份里的记号，内容是它从哪来 */
export const COPY_MARK = '.agent-panel-mount'

/**
 * none 没有；ok 指向（或复制自）这个目录；panel 是面板放的，但指向另一个数据目录的挂载目录；
 * other 是别的东西，不能碰
 */
export type LinkState = 'none' | 'ok' | 'panel' | 'other'

const norm = (p: string) => {
  // Windows 读回来的联接目标带 \\?\ 前缀、结尾可能有斜杠，盘符大小写也不定
  const s = p
    .replace(/^\\\\\?\\/, '')
    .replaceAll('\\', '/')
    .replace(/\/+$/, '')
  return process.platform === 'win32' ? s.toLowerCase() : s
}
/** 面板的挂载目录长这样：<数据目录>/mount/<哪个 Agent>/skills */
const PANEL_TARGET = /\/mount\/[\w-]+\/skills$/

/** 现在指向（复制自）哪里；不是链接也不是面板复制的那份时为空 */
export async function linkTarget(file: string): Promise<{ to: string; mode: 'link' | 'copy' } | undefined> {
  const st = await lstat(file).catch(() => undefined)
  if (!st) return undefined
  if (st.isSymbolicLink()) return { to: path.resolve(path.dirname(file), await readlink(file)), mode: 'link' }
  if (!st.isDirectory()) return undefined
  const mark = await readFile(path.join(file, COPY_MARK), 'utf8').catch(() => undefined)
  return mark === undefined ? undefined : { to: mark.trim(), mode: 'copy' }
}

export async function linkState(file: string, target: string): Promise<LinkState> {
  if (!(await lstat(file).catch(() => undefined))) return 'none'
  const now = await linkTarget(file)
  if (!now) return 'other'
  if (norm(now.to) === norm(target)) return 'ok'
  return PANEL_TARGET.test(norm(now.to)) ? 'panel' : 'other'
}

/** 拿掉链接或面板复制的那份。只在 linkState 是 ok / panel 时调；链接只删链接本身，绝不往里删 */
export async function removeLink(file: string): Promise<void> {
  const st = await lstat(file).catch(() => undefined)
  if (!st) return
  if (st.isSymbolicLink()) return unlink(file).catch(() => rmdir(file))
  if ((await linkTarget(file))?.mode !== 'copy') return
  const gone = (f: string) => rm(f, { recursive: true, force: true, maxRetries: 5 })
  // 记号最后删：里面有文件正被打开、只删掉一部分时，剩下的那份下次还认得出是面板的
  for (const name of await readdir(file)) if (name !== COPY_MARK) await gone(path.join(file, name))
  await gone(file)
}
