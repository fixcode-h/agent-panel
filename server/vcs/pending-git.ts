/**
 * Git：这个目录下没提交的改动，分「已暂存 / 未暂存 / 未跟踪」三组（和常见 Git 客户端一样，一个文件可以同时在前两组）。
 * 只读本地：status + 两次 numstat，不 fetch
 */
import path from 'node:path'
import {
  PENDING_FILES_MAX,
  type PendingChanges,
  type PendingFile,
  type PendingGroup,
} from '../../shared/vcs/pending.ts'
import { gitRun } from '../exec/git.ts'

const ACTION: Record<string, string> = { M: 'edit', A: 'add', D: 'delete', R: 'rename', C: 'add', T: 'edit', U: 'edit' }

/** git status --porcelain=v1 -z：「XY 路径\0」，改名多一段原路径 */
export function parsePorcelain(out: string) {
  const parts = out.split('\0')
  const rows: { x: string; y: string; file: string }[] = []
  for (let i = 0; i < parts.length; i++) {
    const s = parts[i]
    if (s.length < 4) continue
    const x = s[0]
    const y = s[1]
    rows.push({ x, y, file: s.slice(3) })
    if (x === 'R' || x === 'C') i++ // 跳过原路径
  }
  return rows
}

function numstat(out: string) {
  const m = new Map<string, { add: number; del: number; binary: boolean }>()
  for (const line of out.split('\n')) {
    const r = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line)
    if (r) m.set(r[3], { add: Number(r[1]) || 0, del: Number(r[2]) || 0, binary: r[1] === '-' })
  }
  return m
}

export async function gitPending(dir: string, root: string): Promise<PendingChanges> {
  const [st, branch, top] = await Promise.all([
    gitRun(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.']),
    gitRun(dir, ['rev-parse', '--abbrev-ref', 'HEAD']),
    gitRun(dir, ['rev-parse', '--show-toplevel']),
  ])
  if (st.code !== 0) return { vcs: 'git', root, groups: [], note: `问 Git 失败：${(st.stderr || '').split('\n')[0]}` }
  const base = (top.stdout.trim() || root).replace(/\\/g, '/')
  const [staged, unstaged] = await Promise.all([
    gitRun(dir, ['diff', '--cached', '--numstat', '--', '.']),
    gitRun(dir, ['diff', '--numstat', '--', '.']),
  ])
  // numstat 的路径相对仓库根，和 status 一样
  const sNum = numstat(staged.stdout)
  const uNum = numstat(unstaged.stdout)
  const rows = parsePorcelain(st.stdout)
  const groups: Record<'staged' | 'unstaged' | 'untracked', PendingGroup> = {
    staged: { id: 'staged', kind: 'staged', files: [] },
    unstaged: { id: 'unstaged', kind: 'unstaged', files: [] },
    untracked: { id: 'untracked', kind: 'untracked', files: [] },
  }
  const abs = (f: string) => path.posix.join(base, f)
  const withStat = (f: PendingFile, n?: { add: number; del: number; binary: boolean }): PendingFile =>
    n ? { ...f, add: n.add, del: n.del, ...(n.binary && { binary: true }) } : f
  let count = 0
  for (const r of rows) {
    if (count >= PENDING_FILES_MAX) break
    count++
    if (r.x === '?') {
      groups.untracked.files.push({ path: abs(r.file), action: 'untracked' })
      continue
    }
    if (r.x !== ' ')
      groups.staged.files.push(withStat({ path: abs(r.file), action: ACTION[r.x] ?? 'edit' }, sNum.get(r.file)))
    if (r.y !== ' ')
      groups.unstaged.files.push(withStat({ path: abs(r.file), action: ACTION[r.y] ?? 'edit' }, uNum.get(r.file)))
  }
  return {
    vcs: 'git',
    root: base,
    label: branch.stdout.trim() || undefined,
    groups: Object.values(groups).filter((g) => g.files.length),
    ...(rows.length > PENDING_FILES_MAX && { truncated: PENDING_FILES_MAX }),
  }
}
