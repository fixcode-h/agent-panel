/**
 * 每轮改动里没有留底的文件（ADR 0112）：P4、SVN 这类没有 git 快照的项目，面板只给 Agent 用编辑工具改的文本文件留底。
 * 命令行改的、二进制资源照样列在卡片上，但撤不了：写清是哪种原因，不能装作没改，也不能让用户以为撤掉了
 */
import { z } from 'zod'
import { t } from '../i18n.ts'

/** 每轮改动里的一段记在面板的留底里（不是 git 快照）：编号的写法见 server/turn/keep/read.ts */
export const isKept = (s: { from: string }) => s.from.startsWith('keep:')

export const KeepWhy = z.enum(['command', 'binary', 'large', 'full', 'missed'])
export type KeepWhy = z.infer<typeof KeepWhy>

export const Unkept = z.object({ path: z.string(), why: KeepWhy })
export type Unkept = z.infer<typeof Unkept>

/** 为什么没有留底（卡片上悬停、差异窗口里都用这一句） */
export function unkeptWhy(why: KeepWhy): string {
  if (why === 'command') return t('命令行改的，面板没有留底，不能单独撤销')
  if (why === 'binary') return t('二进制文件，面板没有留底，不能单独撤销')
  if (why === 'large') return t('文件太大，面板没有留底，不能单独撤销')
  if (why === 'full') return t('这个对话的留底已经到上限，这个文件没有留底，不能单独撤销')
  return t('改之前面板没来得及留底，不能单独撤销')
}
