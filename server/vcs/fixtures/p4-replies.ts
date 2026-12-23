/** 读录下来的真 p4 应答（./record-p4.ts 录的）：单测的假 p4 用它们回话，不另手写一份 */
import replies from './p4-replies.json' with { type: 'json' }

export interface P4Reply {
  args: string[]
  code: number
  out: string
  /** 已经去掉首尾空白 */
  err: string
}

export type P4ReplyName = keyof typeof replies

/** 录下来的一条，形状和 P4Run 的返回一样（stdout 去掉最后一个换行，和 p4Runner 一致）。dirs 是工作区根目录要换成什么（默认 /me、/mate） */
export function p4Reply(name: P4ReplyName, dirs: { me?: string; mate?: string } = {}) {
  const r: P4Reply = replies[name]
  const fill = (s: string) => s.replaceAll('{me}', dirs.me ?? '/me').replaceAll('{mate}', dirs.mate ?? '/mate')
  return { ok: r.code === 0, out: fill(r.out).replace(/\n$/, ''), err: fill(r.err), args: r.args.map(fill) }
}
