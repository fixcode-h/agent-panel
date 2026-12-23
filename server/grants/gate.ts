/**
 * 面板自己发起的授权只走这一个入口（重构设计 2026-12-18 第 4.1 节）：插件确认、自建工具、启动工作流、后台命令、门禁放行都调 grantGate。
 * 顺序固定：用户拒绝过这一个询问、选了不再询问的直接按拒绝处理（./denied.ts）；再问自动放行来源（./auto.ts：工作流自带、
 * 本对话规则……），命中就直接放行；都没命中才弹授权卡。没弹卡的都留一行记录、挂上小标。
 * 用户勾着「本对话不再询问」回答的记进 task.grants（shared/grants/store.ts）：允许按类记，拒绝只记这一个询问。
 * 调用方只管拼请求、把结果翻译成自己要回的话，不再各写一遍「查规则 → 记录 → 弹卡 → 存规则」
 */
import { askKey } from '../../shared/grants/ask-key.ts'
import { addGrant } from '../../shared/grants/store.ts'
import type { GrantVia, NoteGrant, TaskRequest, ToolUse } from '../../shared/schema.ts'
import { panelRequest, type RequestCtx } from '../exec/panel-requests.ts'
import { autoGrant } from './auto.ts'
import { deniedBefore, deniedText } from './denied.ts'
import type { GrantMode } from './mode.ts'
import { recordGrant, type GrantMatch } from './record.ts'

export interface GrantSpec {
  /** 卡片种类：运行命令的写 command（卡片按命令显示），其余默认 tool */
  kind?: 'tool' | 'command'
  /** 规则键；空串表示每次都问（卡上不给「本对话不再询问」） */
  rule: string
  /** 规则给人看的说法（卡片勾选框的说明、记录那一行） */
  label: string
  /** 卡片标题 */
  title: string
  detail: string
  diff?: string
  step: string
  agentId: string
  purpose?: TaskRequest['purpose']
  /** 「同一个询问」指什么（记住拒绝用，shared/grants/ask-key.ts）：不给就是卡片内容一模一样；详情里有每次不同的话时给 */
  same?: string
  /** 自动放行时记录那一行里写的（默认用 title）：自建工具写实际跑的命令 */
  line?: string
  /** 要跑的命令原文、这一轮的权限档位：运行命令的才给，自动放行按它们判断（./auto.ts 的 AutoSpec） */
  command?: string
  mode?: GrantMode
  /** 自动放行的小标挂到哪张工具卡片上：认准了的直接给 row，否则按 match 找 */
  match?: GrantMatch
  row?: ToolUse
  /** 弹了卡、等用户点的时候怎么等（让出 API 名额）；自动放行的不走它：让出再拿回可能要排在别人后面 */
  wait?: <T>(ask: () => Promise<T>) => Promise<T>
}

export type GrantOutcome =
  /** 放行：via 是自动放行的来源，用户在卡上点的为 user；always 表示之后同类不再问 */
  | { allow: true; always: boolean; via: GrantVia; message: string }
  /** 没放行：gone 表示请求作废了（对话被停止、这次调用断开），不是用户拒绝 */
  | { allow: false; gone: boolean; message: string; before?: undefined }
  /** 没弹卡，按用户之前的拒绝处理：message 是回给 Agent 的说明，不是用户说的话 */
  | { allow: false; gone: false; message: string; before: true }

/** 没放行时接在「用户没有同意 X」后面的一段：用户这次说的话，或者「是按之前的拒绝处理的」；各调用方都用它，别把面板的说明写成用户说的 */
export function deniedSaid(r: { message: string; before?: true }): string {
  // 各调用方后面都接句号：这段话自己结尾的句号去掉，不然成了「（……等用户回话。）。」
  const said = r.message.trim().replace(/[。.]+$/, '')
  return !said ? '' : r.before ? `（${said}）` : `，说：${said}`
}

export async function grantGate(ctx: RequestCtx, spec: GrantSpec, own?: Set<string>): Promise<GrantOutcome> {
  const { task } = ctx
  const line = spec.line ?? spec.title
  // 卡上有勾选框（带规则键）的才可能记过拒绝
  const same = spec.rule ? askKey({ ...spec, kind: spec.kind ?? 'tool' }) : undefined
  const record = (text: string, grant: NoteGrant) =>
    recordGrant(ctx, { agentId: spec.agentId, step: spec.step, text, grant, match: spec.match, row: spec.row })
  const before = deniedBefore(task, { ask: same, title: line, command: spec.command, purpose: spec.purpose })
  if (before) {
    record(deniedText(line), { via: 'rule', denied: true, label: '', title: line, rule: same })
    return { allow: false, gone: false, message: before, before: true }
  }
  const hit = autoGrant(task, {
    rule: spec.rule,
    label: spec.label,
    title: line,
    step: spec.step,
    command: spec.command,
    ask: same,
    mode: spec.mode,
  })
  if (hit) {
    record(hit.text, { via: hit.via, label: hit.label, title: line, ...(hit.rule ? { rule: hit.rule } : {}) })
    return { allow: true, always: true, via: hit.via, message: '' }
  }
  const ask = () =>
    panelRequest(
      ctx,
      {
        step: spec.step,
        agentId: spec.agentId,
        kind: spec.kind ?? 'tool',
        ...(spec.purpose ? { purpose: spec.purpose } : {}),
        title: spec.title,
        detail: spec.detail,
        ...(spec.diff ? { diff: spec.diff } : {}),
        ...(spec.rule ? { rule: spec.rule, ask: same, ...(spec.label ? { ruleLabel: spec.label } : {}) } : {}),
      },
      own,
    )
  const r = await (spec.wait ? spec.wait(ask) : ask())
  const message = r?.message ?? r?.answer ?? ''
  if (!r) return { allow: false, gone: true, message }
  if (!r.allow) return { allow: false, gone: false, message }
  const always = !!(r.always && spec.rule)
  // 回答接口（applyAnswer）也会记；这里再记一次，不依赖回答从哪条路进来（addGrant 同一条规则只留一份）
  if (always) addGrant(task, spec.rule)
  return { allow: true, always, via: 'user', message }
}
