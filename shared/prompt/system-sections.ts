/**
 * 系统提示词按段拼、按段记指纹。
 *
 * 有的 CLI（Codex，CLI 定义的 systemPromptPinned）把系统提示词定死在会话第一轮：续接时传新的也不生效，要到压缩后才换。
 * 旧对话想按新规则做，只能把变了的段落补进这一轮的消息里。整段算一个指纹的话，角色改一个字、全局说明动一行，
 * 上万字都要重发一遍并永久留在历史里；所以一段一个指纹，只补变了的那几段。
 *
 * 记录存在 Task.promptSent[会话键].system：跟着「这个会话收到过什么」走，会话换了、压缩过都有同一处作废。
 */
import { hash53 } from '../hash.ts'

/** 系统提示词里的一段 */
export interface SystemSection {
  key: string
  /** 补发时用的名字：模型按它认「同名的规则」 */
  title: string
  text: string
  /**
   * 算指纹用的文字，不写就用 text。text 里带本机路径（技能目录）时写去掉路径的那份：
   * 目录名跟着要带的技能变，规则本身没变，不能因此把整段角色重发
   */
  mark?: string
}

/** 一个会话的系统提示词里现在有哪些规则（段 → 指纹） */
export interface SystemSent {
  /** 记录时的 CLI 会话 id：对不上就当没记过 */
  session: string
  /** 算上补发过的，模型现在看到的是哪一版 */
  now: Record<string, string>
  /**
   * 靠消息补发过的段（含补发的「取消」）。分叉、撤回会截掉后面的消息，留下的是哪一次补的说不准
   * （改成乙又改回甲，撤回到两次之间，会话里最近一次说的是乙），所以分叉后这几段都再补一次。
   * 压缩后也留着：有的 CLI 不报压缩，靠上下文骤降认，撤回同样会骤降，认错了不能把它丢掉
   */
  patched?: string[]
}

export const joinSystem = (sections: SystemSection[]) =>
  sections
    .map((s) => s.text)
    .filter(Boolean)
    .join('\n\n')

export function systemHashes(sections: SystemSection[]): Record<string, string> {
  return Object.fromEntries(sections.filter((s) => s.text).map((s) => [s.key, hash53(s.mark ?? s.text)]))
}

/** 续接这个会话之前，模型看到的是哪一版；没记过（升级前开的会话、换过会话）返回 undefined */
export function knownSystem(rec: SystemSent | undefined, session: string | undefined, fork: boolean) {
  if (!rec || !session || rec.session !== session) return undefined
  // 空串对不上任何指纹：还有这一段就当变了，没有了就说明取消
  return fork ? { ...rec.now, ...Object.fromEntries((rec.patched ?? []).map((k) => [k, ''])) } : rec.now
}

/**
 * 续接时要补进这一轮消息的规则：只有变了的、新加的段落，加上被去掉的段落的名字；都没变返回空串。
 * known 没有时也返回空串：不知道会话里是哪一版，宁可等下一次改动，也不把上万字全文重发一遍
 */
export function systemPatch(
  sections: SystemSection[],
  known: Record<string, string> | undefined,
  titleOf: (key: string) => string,
): string {
  if (!known) return ''
  const now = systemHashes(sections)
  const changed = sections.filter((s) => s.text && known[s.key] !== now[s.key])
  const gone = Object.keys(known).filter((k) => !(k in now))
  if (!changed.length && !gone.length) return ''
  // 每段的正文自己带着各级标题，用成对的标签框起来：哪里开始哪里结束看得清，不会和后面用户的话连在一起
  return [
    '## 规则更新\n以下替换之前的同名规则：系统提示词里的和之前更新过的旧版都作废，没有列出的不变。',
    ...changed.map((s) => `<规则 名称="${s.title}">\n${s.text}\n</规则>`),
    gone.length ? `已经取消、不要再照着做的规则：${gone.map((k) => `「${titleOf(k)}」`).join('、')}。` : '',
  ]
    .filter(Boolean)
    .join('\n\n')
}

/**
 * CLI 收下这一轮之后要记的：
 * - 新会话：就是这次传的那份；
 * - 续接、补发了：模型看到的换成这次的，补过哪几段另外记着；
 * - 续接、没补发（没变，或者这一轮不能补）：照旧，只是分叉后会话 id 换了；
 * - 续接、以前没记过：拿这次的当基准，以后的改动从这里比。
 */
export function nextSystem(o: {
  session: string
  sent: Record<string, string>
  /** 续接（含分叉）旧会话 */
  resumed: boolean
  fork: boolean
  patched: boolean
  prev: SystemSent | undefined
}): SystemSent {
  const known = o.resumed && o.prev ? knownSystem(o.prev, o.prev.session, o.fork) : undefined
  if (!known) return { session: o.session, now: o.sent }
  const changed = Object.keys({ ...known, ...o.sent }).filter((k) => o.patched && known[k] !== o.sent[k])
  const patched = [...new Set([...(o.prev!.patched ?? []), ...changed])]
  return { session: o.session, now: o.patched ? o.sent : known, ...(patched.length ? { patched } : {}) }
}
