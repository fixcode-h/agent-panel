/**
 * 取 P4 里一个文件某一版的原始字节（版本管理服务，ADR 0073）。没有这一版、没有这个文件、或那一版是删除时返回 null。
 *
 * 不用 print -q：没有这一版时 p4 的退出码也是 0、stdout 是空的，只在 stderr 说一句；那一版是删除时连这句都没有，
 * 和真的空文件分不开——以前就把「没有」当成了空文件（2026-12-23）。不带 -q 时内容前面有一行「库路径#版本 - 动作 change …」，有没有它就是有没有这一版
 */
import { vcsExec, vcsWhy } from './run.ts'

const MISSING = /no such file|no file\(s\) at that revision|file\(s\) not on client|file\(s\) not in client view/i

/** spec 是 p4 认的写法：转义过的路径（./p4-path.ts 的 p4Esc）加版本号 */
export async function p4Print(spec: string, cwd: string): Promise<Buffer | null> {
  const args = ['print', spec]
  const r = await vcsExec('p4', args, cwd)
  if (r.ok) {
    const nl = r.stdout.indexOf('\n')
    const head = r.stdout.subarray(0, Math.max(0, nl)).toString('utf8')
    if (/#\d+ - (?:move\/)?delete change /.test(head)) return null
    if (head) return r.stdout.subarray(nl + 1)
  }
  if (MISSING.test(r.stderr)) return null
  throw new Error(vcsWhy('p4', args, r))
}
