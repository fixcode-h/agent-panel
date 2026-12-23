/**
 * run_background 的命令过授权（shared/host/background-grant.ts）：和 CLI 自己跑命令用同一套判断、同一类卡。
 * 只有要确认的命令（shared/shell/risky.ts）才走授权，平常的编译、测试、装依赖不弹也不留记录；
 * 卡上勾「本对话不再询问」记的就是「所有命令」（command:*），两边哪边勾过都算。
 * 自建工具、插件自己交给后台的命令不走这里（docs/lessons/asks.md：用户审过存下的默认直接跑）
 */
import { commandRule, ruleText } from '../../shared/allow-rules.ts'
import { t } from '../../shared/i18n.ts'
import { riskyCommand } from '../../shared/shell/risky.ts'
import type { RequestCtx } from '../exec/panel-requests.ts'
import { clipDetail, oneLine } from '../exec/parsers.ts'
import { grantGate, type GrantSpec } from './gate.ts'

export async function backgroundGrant(
  ctx: RequestCtx,
  o: {
    command: string
    step: string
    agentId: string
    /** 不确认的那一档权限的名字；不是这一档时为空 */
    skipAll: string
    /** 见 GrantSpec.wait */
    wait?: GrantSpec['wait']
  },
): Promise<string> {
  const why = riskyCommand(o.command)
  if (!why) return ''
  const rule = commandRule(o.command)
  const r = await grantGate(ctx, {
    kind: 'command',
    rule,
    label: ruleText(rule),
    title: t('运行命令：{cmd}', { cmd: oneLine(o.command) }),
    detail: [t('Agent 要在后台跑这条命令（{why}）', { why }), clipDetail(o.command)].join('\n\n'),
    step: o.step,
    agentId: o.agentId,
    line: oneLine(o.command),
    command: o.command,
    skipAll: o.skipAll,
    wait: o.wait,
    match: { kinds: ['other'], label: /run_background/, running: true },
  })
  if (r.allow) return ''
  if (r.gone) return '【面板】请求作废了（对话被停止，或这次调用断开了）：命令没有执行。'
  return `【面板】用户没有同意运行这条命令，没有执行${r.message ? `。用户说：${r.message}` : ''}。不要换个写法、也不要改用自己的命令工具再跑一遍；按用户说的做，拿不准就问用户。`
}
