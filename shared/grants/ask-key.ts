/**
 * 「同一个询问」的键：授权卡上勾着「本对话不再询问」点拒绝时，按它记进对话（task.grants 里带 denied 的那条）。
 *
 * 允许按类记（rule：所有命令、同一个目录、同一个工具……），拒绝只记这一个询问：拒绝一条 `npm publish` 不等于
 * 之后什么命令都不许跑，按类记会把 Agent 后面的活全堵死，用户还看不出为什么。所以卡片上写的内容一模一样才算同一个，
 * 换了参数、换了要改的内容就照常再问，宁可多问一次
 */
import { contentHash } from '../hash.ts'
import type { TaskRequest } from '../schema.ts'

export interface AskParts extends Pick<TaskRequest, 'kind' | 'title'>, Partial<Pick<TaskRequest, 'detail' | 'diff'>> {
  purpose?: TaskRequest['purpose']
  /** 命令原文：运行命令只按它认，CLI 自己跑的和交给 run_background 的算同一条；详情里有 CLI 写的理由，每次措辞不同，不算进去 */
  command?: string
  /** 调用方说得清「同一个」指什么时给（门禁放行：哪个门禁拦了什么，卡片详情里 Agent 转述的理由每次不同） */
  same?: string
}

export function askKey(o: AskParts): string {
  const cmd = o.command?.trim().replace(/\r\n/g, '\n')
  if (cmd) return `ask:${contentHash(['command', cmd])}`
  if (o.same) return `ask:${contentHash([o.purpose ?? o.kind, o.same])}`
  return `ask:${contentHash([o.kind, o.purpose ?? '', o.title, o.detail ?? '', o.diff ?? ''])}`
}
