/**
 * 对话里 Agent 启动工作流前先问用户（用户 2026-12-02，shared/host/workflow-grant.ts）。
 * 走统一的授权卡（规则键 workflow:start，授权类型见 shared/grants/kinds.ts）：「本对话不再询问」记进 task.allowRules，
 * 之后这个对话里再启动工作流直接允许、在工具卡片上留放行小标。用户这一轮自己点名了这个工作流（输入框「引入工作流」、
 * 「在项目里运行」）就是用户要的，不再问
 */
import { ruleAllowed } from '../../shared/allow-rules.ts'
import { namedWorkflow } from '../../shared/flow/run.ts'
import { WORKFLOW_RULE } from '../../shared/grants/kinds.ts'
import type { WorkflowGrantInfo } from '../../shared/host/workflow-grant.ts'
import { t } from '../../shared/i18n.ts'
import { clip } from '../../shared/text.ts'
import { panelRequest, type RequestCtx } from '../exec/panel-requests.ts'
import { recordGrant } from './record.ts'

/** 这一轮用户的原话点名了这个工作流（看用户打的字，不看模型转述） */
export function userNamed(prompt: string, info: Pick<WorkflowGrantInfo, 'workflowId' | 'workflow'>) {
  const named = namedWorkflow(prompt.trim())
  if (!named) return false
  const id = /^用工作流「[^」\n]+」（id ([^）\n]*)）做：/.exec(prompt.trim())?.[1]
  return id ? id === info.workflowId : named.name === info.workflow
}

export async function workflowGrant(
  ctx: RequestCtx & { prompt: string },
  info: WorkflowGrantInfo,
  own?: Set<string>,
): Promise<{ ok: boolean; info: string }> {
  const { task } = ctx
  if (userNamed(ctx.prompt, info)) return { ok: true, info: '' }
  const label = t('启动工作流')
  if (ruleAllowed(task.allowRules ?? [], WORKFLOW_RULE)) {
    recordGrant(ctx, {
      agentId: '',
      step: '',
      text: t('按这个对话的放行规则自动允许（{rule}）：{line}', { rule: label, line: info.title }),
      grant: { via: 'rule', rule: WORKFLOW_RULE, label, title: info.title },
      match: { kinds: ['other'], label: /start_workflow/, running: true },
    })
    return { ok: true, info: '' }
  }
  const r = await panelRequest(
    ctx,
    {
      step: '',
      agentId: '',
      kind: 'tool',
      title: t('Agent 要启动工作流「{name}」', { name: info.workflow }),
      detail: [
        t('运行标题：{title}', { title: info.title }),
        t('要做的事：\n{input}', { input: clip(info.input, 2000) }),
        t('工作流会按流程图一个节点一个节点地跑，改代码的在自己的分支上做，跑完等合回。'),
      ].join('\n\n'),
      rule: WORKFLOW_RULE,
      ruleLabel: label,
    },
    own,
  )
  if (!r) return { ok: false, info: '请求作废了（对话被停止，或这次调用断开了）：工作流没有启动。' }
  if (!r.allow)
    return {
      ok: false,
      info: `用户没有同意启动工作流${r.message ? `，说：${r.message}` : ''}。不要换个工作流或换个说法再起；按用户说的做，拿不准就问用户。`,
    }
  // 本对话不再询问：回答接口（applyAnswer）也会记，这里再记一次，不依赖回答从哪条路进来
  if (r.always && !(task.allowRules ?? []).includes(WORKFLOW_RULE))
    task.allowRules = [...(task.allowRules ?? []), WORKFLOW_RULE]
  return { ok: true, info: r.message ? `（用户同意时补充：${r.message}）` : '' }
}
