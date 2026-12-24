import { realpath } from 'node:fs/promises'
import path from 'node:path'

/**
 * 真实路径。目标还不存在（新建文件、目录）时没法直接 realpath：
 * 先对最近的已存在祖先做 realpath，再把剩下那几段拼回去。
 */
export async function realOf(full: string): Promise<string> {
  const real = await realpath(full).catch(() => null)
  if (real) return real
  const parent = path.dirname(full)
  // 到盘符根或 / 还解析不了，说明上面已经没有能解析的目录了
  if (parent === full) return full
  return path.join(await realOf(parent), path.basename(full))
}

/**
 * root 下面一个路径的真实位置，写法还是从 root 开头：只换掉 root 下面的软链接（`.claude/skills` 链到 `.agents/skills`）。
 * P4 只认真实位置，照着链接那头的路径 add 会多出一份；root 自己可能是 subst 的盘、联接点，跟着换成真实路径 P4 又不认了
 */
export async function realUnder(root: string, full: string): Promise<string> {
  const real = await realOf(full)
  const rel = path.relative(await realOf(root), real)
  // 链到 root 外面去的就用真实路径
  return rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) ? real : path.join(root, rel)
}
