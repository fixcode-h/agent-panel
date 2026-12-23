/**
 * P4：这个目录下打开着的文件，按变更列表分组。
 * 一次 info 拿 client 名，再并行一次 fstat -Ro（只问 dir/...，带 change、版本号、别人开着）和一次 changes -s pending（描述）。
 * 不用 p4 opened：它不给 have / head，判断不了落后；也不用 describe：每个变更列表一次，太慢
 */
import {
  PENDING_FILES_MAX,
  type PendingChanges,
  type PendingFile,
  type PendingGroup,
} from '../../shared/vcs/pending.ts'
import { p4Runner, parseZtag, type P4Run } from '../p4-split.ts'
import { p4Tree } from './p4-path.ts'
import { isUnresolved, UNRESOLVED } from './p4-resolve.ts'
import { p4Why } from './p4-why.ts'

/** 没法合并的文件类型（p4 的 headType）：和 ./status.ts、./p4-plan.ts 同一条规则 */
const UNMERGEABLE = /binary|apple|resource/i
const FIELDS = `clientFile,depotFile,action,change,headRev,haveRev,${UNRESOLVED},headType,type,otherOpen,otherOpen0,otherOpen1,otherOpen2`

const slash = (p: string) => p.replace(/\\/g, '/')

export async function p4Pending(dir: string, root: string, run: P4Run = p4Runner(dir)): Promise<PendingChanges> {
  const info = await run(['-ztag', 'info'])
  const client = parseZtag(info.out)[0]?.clientName ?? ''
  if (!info.ok || !client || client === '*unknown*')
    return {
      vcs: 'p4',
      root,
      groups: [],
      note: `问 P4 失败：${p4Why(info.err) || '找不到这个目录对应的 client'}`,
    }
  const [st, ch] = await Promise.all([
    run(['-ztag', 'fstat', '-Ro', '-T', FIELDS, p4Tree(dir)]),
    run(['-ztag', 'changes', '-s', 'pending', '-l', '-c', client]),
  ])
  // 目录下没有打开的文件时 fstat 在 stderr 说「file(s) not opened on this client」：当成空，不报错
  const why = p4Why(st.err)
  if (!st.ok && why) return { vcs: 'p4', root, label: client, groups: [], note: `问 P4 失败：${why}` }
  const descs = new Map<string, { desc: string; shelved: boolean }>()
  for (const c of parseZtag(ch.out))
    if (c.change) descs.set(c.change, { desc: (c.desc ?? '').trim(), shelved: 'shelved' in c })
  const recs = parseZtag(st.out).filter((r) => r.clientFile)
  const groups = new Map<string, PendingGroup>()
  for (const r of recs.slice(0, PENDING_FILES_MAX)) {
    const id = r.change || 'default'
    let g = groups.get(id)
    if (!g) {
      const d = descs.get(id)
      g = { id, kind: id === 'default' ? 'default' : 'changelist', files: [] }
      if (d?.desc) g.desc = d.desc
      if (d?.shelved) g.shelved = true
      groups.set(id, g)
    }
    g.files.push(fileOf(r))
  }
  const sorted = [...groups.values()].sort((a, b) =>
    a.id === 'default' ? -1 : b.id === 'default' ? 1 : Number(a.id) - Number(b.id),
  )
  return {
    vcs: 'p4',
    root,
    label: client,
    groups: sorted,
    ...(recs.length > PENDING_FILES_MAX && { truncated: PENDING_FILES_MAX }),
  }
}

function fileOf(r: Record<string, string>): PendingFile {
  const have = Number(r.haveRev || 0)
  const head = Number(r.headRev || 0)
  const named = [r.otherOpen0, r.otherOpen1, r.otherOpen2].filter(Boolean)
  const n = Number(r.otherOpen || 0)
  return {
    path: slash(r.clientFile),
    action: r.action || 'edit',
    ...(r.depotFile && { depot: r.depotFile }),
    ...(head > 0 && have > 0 && have < head && { behind: true, have, head }),
    ...(head > 0 && { head }),
    ...(have > 0 && { have }),
    ...(isUnresolved(r) && { unresolved: true }),
    ...(n > 0 && { others: n > named.length ? [...named, `等 ${n} 人`] : named }),
    ...(UNMERGEABLE.test(r.headType || r.type || '') && { binary: true }),
  }
}
