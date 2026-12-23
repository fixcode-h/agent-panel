/**
 * 往指定 changelist 里打开文件并核对真的打开了（cherry-pick 往目标工作区搬改动用）。
 * p4 对「file(s) not on client」「currently opened in another changelist」这类情况只打警告、退出码还是 0，
 * 只看退出码会把没打开的文件当成搬好了：内容写进了本地文件，changelist 却是空的（用户 2026-12-21 报）。
 * 所以打开后再 fstat 一次，以 P4 里记的为准。
 */
import { parseZtag, type P4Run } from '../p4-split.ts'
import { p4Esc, p4Special } from './p4-path.ts'

/** 目标工作区里一个文件在 P4 里的样子（fstat 一次） */
export interface P4FileState {
  /** 库里最新版的版本号；库里没有、或最新一版是删除时为 0 */
  headRev: number
  /** 这个工作区同步到的版本；0 = 没同步过（not on client） */
  haveRev: number
  /** 已经打开时的动作（edit / add / delete…），没打开是空串 */
  action: string
  /** 打开在哪个 changelist（default 或编号） */
  change: string
}

export async function p4FileState(run: P4Run, file: string): Promise<P4FileState> {
  const r = parseZtag(
    (await run(['-ztag', 'fstat', '-T', 'headRev,headAction,haveRev,action,change', p4Esc(file)])).out,
  )[0]
  const deleted = /delete/.test(r?.headAction ?? '')
  return {
    headRev: deleted ? 0 : Number(r?.headRev || 0),
    haveRev: Number(r?.haveRev || 0),
    action: r?.action ?? '',
    change: r?.change ?? '',
  }
}

/**
 * p4 edit / add / delete 进 changelist，再 fstat 核对文件确实打开在这个 changelist 里。
 * keepRev：库里有、这个工作区却没同步过（not on client）的文件 p4 edit 会被拒，先 p4 sync -k 记成已同步到这一版
 * （-k 只改服务器上的 have 记录，不动本地文件，不算违背「不 sync」：调用方要先确认本地文件就是这一版或已经是要写的内容）。
 * 返回出错原因（写给用户看），空串是成功
 */
export async function p4OpenChecked(
  run: P4Run,
  verb: 'edit' | 'add' | 'delete',
  change: string,
  file: string,
  keepRev = 0,
): Promise<string> {
  if (keepRev) {
    const k = await run(['sync', '-k', `${p4Esc(file)}#${keepRev}`])
    if (!k.ok) return `p4 sync -k 失败（${k.err || k.out}）`
  }
  // add 认原样的文件名（带特殊字符要 -f），别的认转义过的
  const target = verb !== 'add' ? [p4Esc(file)] : p4Special(file) ? ['-f', file] : [file]
  const r = await run([verb, '-c', change, ...target])
  if (!r.ok) return `p4 ${verb} 失败（${r.err || r.out}）`
  const st = await p4FileState(run, file)
  if (st.action === verb && st.change === change) return ''
  const said = (r.err || r.out).trim()
  if (st.action && st.change !== change)
    return `已经打开在 changelist ${st.change} 里（${st.action}），没有挪过来，也没改它；要搬的话先在目标工作区把它 revert 或挪到别的 changelist`
  return `p4 ${verb} 没把它打开${said ? `（${said}）` : ''}`
}
