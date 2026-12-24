/**
 * 问 P4 的一条命令是不是真的失败了，失败时给一行说得清的原因（版本管理服务，ADR 0073）。
 * 「没有打开的文件」「不在库里」「不在这个工作区里」p4 也写在 stderr，那是答案、不是出错；
 * 真出错时原因常常不在第一行——连不上时第一行只有「Perforce client error:」，只取第一行等于没说
 */
import { clip } from '../../shared/text.ts'

const ANSWER = /no such file|not on client|not opened|not in client view|not under client's root|is not under client/i

/** 没有真的出错时是空串 */
export function p4Why(err: string): string {
  const lines = err.split(/\r?\n/).filter((l) => l.trim() && !ANSWER.test(l))
  return clip(lines.join(' '), 300, { oneLine: true })
}

/** vcsWhy（./run.ts）那一句、或 p4 自己的报错说的是服务器连不上、没有响应：现在再试也没用，过一会儿再说 */
export const vcsDown = (why: string) =>
  /没有响应|超时没有结束|connect to server failed|tcp (?:connect|receive|send)/i.test(why)
