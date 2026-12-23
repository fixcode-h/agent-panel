import type { TaskMessage } from '../schema.ts'

/**
 * 用户在这个对话里亲口发的消息：不是别的对话转来的（peer）、不是面板推回 CLI 的（panel：后台结果、编译结果、催促……），
 * 也不是空消息。面板推的消息 role 也是 user（要交给 CLI），按 role 判断会把它们当成用户说的话，
 * 所以凡是「用户说过什么」的地方（轮次导航、评审附原话、引用原话、插话待处理）都走这一个判断
 */
export const isOwnWords = (m: TaskMessage) => m.role === 'user' && !m.peer && !m.panel && !!m.text.trim()

/** 父对话的来信里算用户说的：替这个子对话回答了提问，或者转述时附了用户 at 之后说的原话（peer.said，面板按消息取的） */
const relayed = (peer: NonNullable<TaskMessage['peer']>, at: string) =>
  peer.rel === 'parent' && (peer.kind === 'answer' || !!peer.said?.some((q) => q.at > at))

/**
 * 用户在 at 之后又发过话：自己发的（只带附件的也算），或者经父对话说的（relayed）。
 * 父对话的 AI、别的对话发来的信和面板推的结果不算：放行「没做完不收尾」这一次，管到用户自己下一次发话
 */
export const spokeSince = (msgs: Pick<TaskMessage, 'role' | 'peer' | 'panel' | 'at'>[], at: string) =>
  msgs.some((m) => m.role === 'user' && !m.panel && m.at > at && (!m.peer || relayed(m.peer, at)))

/**
 * 用户在 at 之后有没有新的话：发过消息，或者在提问卡上答过话。卡片上的回答记成系统消息带 answers，spokeSince 看不到，
 * 「Agent 用提问卡问、用户答可以」就会当成用户没开过口。只点了关闭、没写回答的不算
 */
export const heardSince = (msgs: Pick<TaskMessage, 'role' | 'peer' | 'panel' | 'at' | 'answers'>[], at: string) =>
  spokeSince(msgs, at) || msgs.some((m) => m.at > at && !!m.answers?.some((a) => a.answer.trim()))
