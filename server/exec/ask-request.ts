/**
 * CLI 的确认请求进对话之前：用户拒绝过这一个询问、选了不再询问的直接按拒绝处理（server/grants/denied.ts），
 * 命中这个对话记下的放行规则就直接允许（审批卡上点过「一直允许」，见 shared/allow-rules.ts），否则整理成审批卡要的请求。从 runner.ts 拆出（runner.ts 到了行数上限）
 */
import type { NoteGrant, Task, TaskRequest, ToolUse } from '../../shared/schema.ts'
import { ruleText } from '../../shared/allow-rules.ts'
import { askKey } from '../../shared/grants/ask-key.ts'
import type { CliEvent } from './parsers.ts'
import { awayPicked } from './away-pick.ts'
import { autoGrant } from '../grants/auto.ts'
import { deniedBefore, deniedText } from '../grants/denied.ts'
import type { GrantMode } from '../grants/mode.ts'
import { commandNeedle, recordGrant } from '../grants/record.ts'

type AskEvent = Extract<CliEvent, { type: 'ask' }>

/** 「同一个询问」的键：卡上有勾选框（带规则键）的才可能记拒绝；提问不算 */
const askOf = (ev: AskEvent) => (ev.rule && ev.kind !== 'question' ? askKey({ ...ev, kind: ev.kind }) : undefined)

/**
 * 不用人点的请求（server/grants/auto.ts 的自动放行来源：工作流自带、本对话规则、测试步骤、只读的工具、不用确认的命令、
 * 权限选的是「跳过所有确认」这类不确认的一档）：直接允许，对话数据里记一条（页面上不标，在「放行规则」里查得到）。
 * 用户拒绝过这一个询问、选了不再询问的先直接按拒绝处理，同样记一条、标在工具卡片上。
 * 返回 true 表示已经处理。跳过确认时 CLI 仍会为自带的安全检查发确认（Claude Code 删除工作目录、Windows 路径），
 * 用户选了不确认就不该再弹；真正不可挽回的命令由面板的危险命令守卫在执行前拦下（server/hooks/guards-danger.ts），不靠这张卡
 */
export function autoAnswered(
  task: Task,
  ev: AskEvent,
  /** changed：认工具行晚了一步、过一会儿才挂上小标时推送一次；row：CLI 的请求带了工具调用编号时认出的那张工具卡片 */
  meta: { id: string; step: string; agentId: string; changed?: () => void; row?: ToolUse },
  /** 这一轮的权限档位怎么影响放行（server/grants/mode.ts）；不给就是默认规则 */
  mode?: GrantMode,
): boolean {
  // 提问不按放行规则走；只有「我不在」开着、问题标了能反悔和推荐项时由面板替用户选（away-pick.ts）
  if (ev.kind === 'question') return awayPicked(task, ev, meta)
  const title = ev.command || ev.title
  const ask = askOf(ev)
  // 小标挂到这次调用的工具卡片上（server/grants/record.ts）：命令按开头认，改文件、其他工具按标题认
  const record = (text: string, grant: NoteGrant) =>
    recordGrant(
      { task, newId: () => meta.id, changed: meta.changed ?? (() => {}) },
      {
        id: meta.id,
        agentId: meta.agentId,
        step: meta.step,
        text,
        grant,
        row: meta.row,
        // 查找、读文件的工具行标题是查的词和路径，和请求的标题对不上，只认还在执行的那一行
        match: ev.readOnly
          ? { kinds: ['read', 'search'], running: true }
          : {
              kinds: ev.kind === 'file' ? ['edit'] : ev.kind === 'command' ? ['run', 'search'] : ['other'],
              needle: commandNeedle(title),
            },
      },
    )
  const before = deniedBefore(task, { ask, title, command: ev.command })
  if (before) {
    record(deniedText(title), { via: 'rule', denied: true, label: '', title, rule: ask })
    // 说明走 advice：Codex 的审批只能回「拒绝」，带不了话，由适配器插话交给这一轮（server/exec/rpc/codex.ts）
    ev.reply({ allow: false, message: '【面板】按用户之前的拒绝处理，没有执行。', advice: before })
    return true
  }
  const hit = autoGrant(task, {
    rule: ev.rule ?? '',
    label: ev.rule ? ruleText(ev.rule) : '',
    title: ev.title,
    step: meta.step,
    command: ev.kind === 'command' ? ev.command : undefined,
    ask,
    readOnly: ev.readOnly,
    mode,
  })
  if (!hit) return false
  record(hit.text, { via: hit.via, label: hit.label, title, ...(hit.rule ? { rule: hit.rule } : {}) })
  ev.reply({ allow: true })
  return true
}

/** 审批卡要的请求 */
export function requestOf(ev: AskEvent, meta: { id: string; step: string; agentId: string }): TaskRequest {
  const ask = askOf(ev)
  return {
    ...meta,
    kind: ev.kind,
    title: ev.title,
    detail: ev.detail,
    options: ev.options ?? [],
    ...(ev.questions ? { questions: ev.questions } : {}),
    ...(ev.diff ? { diff: ev.diff } : {}),
    ...(ev.rule ? { rule: ev.rule } : {}),
    ...(ask ? { ask } : {}),
    at: new Date().toISOString(),
  }
}
