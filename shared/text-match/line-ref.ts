/**
 * 路径结尾的「位置」后缀：`a.cpp:12`、`a.cpp:12:5`、`a.cpp:11-12`、`a.cpp:11–12`、`a.cpp#L11-L12`。
 * 以前各处各写一份只认 `:行号` 的正则，模型写成行号范围（`:577-588`）时整串路径都认不出来：
 * 对话里退回成一长串红色行内代码（用户 2026-12-10 截图），诊断报告里文件名后面挂着「-588」。新地方一律用这里的。
 */

/** 后缀的正则源码（不带 $，方便嵌进别的正则）：第 1/3 组起始行，第 2/4 组结束行 */
export const LINE_SUFFIX_SRC = String.raw`(?::(\d+)(?:[-–~](\d+)|:\d+)?|#L(\d+)(?:-L?(\d+))?)`
const TAIL = new RegExp(`${LINE_SUFFIX_SRC}$`)
/** 同一个后缀的不捕获写法：嵌进带编号分组的大正则时用，不打乱别的分组号 */
export const LINE_SUFFIX_NC = String.raw`(?::\d+(?:[-–~]\d+|:\d+)?|#L\d+(?:-L?\d+)?)`

export interface LineRef {
  path: string
  /** 起始行（从 1 开始） */
  line?: number
  /** 范围的结束行；只有比起始行大才有 */
  endLine?: number
}

/** 拆出路径和位置；没有后缀时原样返回 path */
export function splitLineRef(s: string): LineRef {
  const m = TAIL.exec(s)
  if (!m) return { path: s }
  const line = Number(m[1] ?? m[3])
  const end = Number(m[2] ?? m[4])
  return { path: s.slice(0, m.index), line, ...(end > line ? { endLine: end } : {}) }
}

/** 只要路径：去掉结尾的位置后缀 */
export const stripLineRef = (s: string) => splitLineRef(s).path

/** 位置的显示文字：`:12` 或 `:11-12` */
export const lineLabel = (r: Pick<LineRef, 'line' | 'endLine'>) =>
  r.line ? `:${r.line}${r.endLine ? `-${r.endLine}` : ''}` : ''
