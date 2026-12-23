/**
 * CLI 的确认请求进对话之前：命中这个对话记下的放行规则就直接允许（审批卡上点过「一直允许」，见 shared/allow-rules.ts），
 * 否则整理成审批卡要的请求。从 runner.ts 拆出（runner.ts 到了行数上限）
 */
import type { Task, TaskRequest, ToolUse } from '../../shared/schema.ts'
import { ruleText } from '../../shared/allow-rules.ts'
import type { CliEvent } from './parsers.ts'
import { awayPicked } from './away-pick.ts'
import { autoGrant } from '../grants/auto.ts'
import type { GrantMode } from '../grants/mode.ts'
import { commandNeedle, recordGrant } from '../grants/record.ts'

type AskEvent = Extract<CliEvent, { type: 'ask' }>

/**
 * 不用人点的请求（server/grants/auto.ts 的自动放行来源：工作流自带、本对话规则、测试步骤、只读的工具、不用确认的命令、
 * 权限选的是「跳过所有确认」这类不确认的一档）：直接允许，对话里留一行说明（自动允许的也要看得见，不悄悄放过）。
 * 返回 true 表示已经处理。跳过确认时 CLI 仍会为自带的安全检查发确认（Claude Code 删除工作目录、Windows 路径），
 * 用户选了不确认就不该再弹；真正不可挽回的命令由面板的危险命令守卫在执行前拦下（server/hooks/guards-danger.ts），不靠这张卡
 */
export function autoAllowed(
  task: Task,
  ev: AskEvent,
  /** changed：认工具行晚了一步、过一会儿才挂上小标时推送一次；row：CLI 的请求带了工具调用编号时认出的那张工具卡片 */
  meta: { id: string; step: string; agentId: string; changed?: () => void; row?: ToolUse },
  /** 这一轮的权限档位怎么影响放行（server/grants/mode.ts）；不给就是默认规则 */
  mode?: GrantMode,
): boolean {
  // 提问不按放行规则走；只有「我不在」开着、问题标了能反悔和推荐项时由面板替用户选（away-pick.ts）
  if (ev.kind === 'question') return awayPicked(task, ev, meta)
  const hit = autoGrant(task, {
    rule: ev.rule ?? '',
    label: ev.rule ? ruleText(ev.rule) : '',
    title: ev.title,
    step: meta.step,
    command: ev.kind === 'command' ? ev.command : undefined,
    readOnly: ev.readOnly,
    mode,
  })
  if (!hit) return false
  // 放行小标挂到这次调用的工具卡片上（server/grants/record.ts）：命令按开头认，改文件、其他工具按标题认
  recordGrant(
    { task, newId: () => meta.id, changed: meta.changed ?? (() => {}) },
    {
      id: meta.id,
      agentId: meta.agentId,
      step: meta.step,
      text: hit.text,
      grant: { via: hit.via, label: hit.label, title: ev.command || ev.title, ...(hit.rule ? { rule: hit.rule } : {}) },
      row: meta.row,
      // 查找、读文件的工具行标题是查的词和路径，和请求的标题对不上，只认还在执行的那一行
      match: ev.readOnly
        ? { kinds: ['read', 'search'], running: true }
        : {
            kinds: ev.kind === 'file' ? ['edit'] : ev.kind === 'command' ? ['run', 'search'] : ['other'],
            needle: commandNeedle(ev.command || ev.title),
          },
    },
  )
  ev.reply({ allow: true })
  return true
}

/** 审批卡要的请求 */
export function requestOf(ev: AskEvent, meta: { id: string; step: string; agentId: string }): TaskRequest {
  return {
    ...meta,
    kind: ev.kind,
    title: ev.title,
    detail: ev.detail,
    options: ev.options ?? [],
    ...(ev.questions ? { questions: ev.questions } : {}),
    ...(ev.diff ? { diff: ev.diff } : {}),
    ...(ev.rule ? { rule: ev.rule } : {}),
    at: new Date().toISOString(),
  }
}
