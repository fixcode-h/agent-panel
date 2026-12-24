/**
 * 项目 AGENTS.md 里的那一段指路（ADR 0115）：这个项目里找代码、看运行中的 UE、编译该用哪个工具。
 * 每个项目用户点了才写，会提交给整个组，所以内容里不带本机路径。和全局说明里的那一段（./block.ts）不是一回事，标记也不同
 */
export interface ProjectGuide {
  projectId: string
  /** 写在哪：项目根的 AGENTS.md（/ 分隔） */
  file: string
  /** none 没写；ours 写着、和现在要写的一样；changed 写着但被改过或已经过时，再写要用户确认 */
  state: 'none' | 'ours' | 'changed'
  /** 现在要写的内容，不含标记行：没写时给用户先看。为空是这个项目没什么可指的（不是 UE、没有 Lua、不归 P4 管） */
  text: string
  /** 要提醒的一句（服务端已按界面语言取好），例如项目的 CLAUDE.md 没有导入 AGENTS.md，那边读不到 */
  note?: string
  /** 标记被改坏了，认不准哪些是面板写的：换和撤都做不了，只能请用户手动删（note 里写着） */
  broken?: true
  /** 刚写好或撤掉、但没记进 P4 时给用户看的一句（只在 POST 的返回里有） */
  untracked?: string
}
