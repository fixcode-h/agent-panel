import { AGENTS_END, AGENTS_START } from '../knowledge/agents-block.ts'
import { GUIDE_END, GUIDE_START } from '../mounts/guide-block.ts'

/**
 * 面板自己写进项目 AGENTS.md 的标记行。它们是 HTML 注释、里面有「agent」，会被当成藏着给模型的话，
 * 用户刚点完写入就看到「发现 2 处要看一下」。整行一字不差才算：只认开头的话，别人照着写一句就能躲过扫描
 */
export const isOwnMark = (line: string) => [GUIDE_START, GUIDE_END, AGENTS_START, AGENTS_END].includes(line.trim())
