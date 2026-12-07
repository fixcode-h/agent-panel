import type { TaskMessage } from '../schema.ts'

/**
 * 用户在这个对话里亲口发的消息：不是别的对话转来的（peer）、不是面板推回 CLI 的（panel：后台结果、编译结果、催促……），
 * 也不是空消息。面板推的消息 role 也是 user（要交给 CLI），按 role 判断会把它们当成用户说的话，
 * 所以凡是「用户说过什么」的地方（轮次导航、评审附原话、引用原话、插话待处理）都走这一个判断
 */
export const isOwnWords = (m: TaskMessage) => m.role === 'user' && !m.peer && !m.panel && !!m.text.trim()
