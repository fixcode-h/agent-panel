/**
 * Codex app-server 向用户要输入的两种请求，换成面板的提问卡（和 Claude Code 的 AskUserQuestion 同一种 ask 事件）：
 * - item/tool/requestUserInput：模型自己的 request_user_input 工具（计划模式等会用）；
 * - mcpServer/elicitation/request：MCP 服务按 MCP elicitation 要用户确认或填表。
 * 以前这两种都回「面板不支持」，模型和 MCP 工具只拿到一个错误（2026-12-11 对照 Codex 0.177 协议补上）
 */
import type { AskQuestion } from '../../../shared/schema.ts'
import { t } from '../../../shared/i18n.ts'
import { toolRule } from '../../../shared/allow-rules.ts'
import type { AskReply, CliEvent } from '../parsers.ts'

type Ask = Omit<Extract<CliEvent, { type: 'ask' }>, 'type' | 'reply'>
const str = (v: unknown) => (typeof v === 'string' ? v : '')

/** 一次提问：卡片上的标题、选项取第一个问题的，多个问题时带 questions */
function questionAsk(qs: AskQuestion[], fallback: string): Ask {
  const q = qs[0] ?? { header: '', question: '', options: [], multiSelect: false }
  return {
    kind: 'question',
    title: q.question || fallback,
    detail: q.header,
    options: q.options.map((x) => x.label),
    questions: qs.length ? qs : undefined,
  }
}

/** 每个问题的回答：一次问了几个时用 answers，只有一个时可能只给了 answer */
const answerAt = (r: AskReply, i: number) =>
  r.answers?.length ? (r.answers[i] ?? '') : i === 0 ? (r.answer ?? '') : ''

/** request_user_input 的问题（Codex 的 ToolRequestUserInputParams） */
export function userInputAsk(p: any): { ask: Ask; answer: (r: AskReply) => unknown } {
  const raw: any[] = Array.isArray(p?.questions) ? p.questions : []
  const qs: AskQuestion[] = raw.map((q) => ({
    header: str(q?.header),
    question: str(q?.question),
    options: (Array.isArray(q?.options) ? q.options : [])
      .map((x: any) => ({ label: str(x?.label), description: str(x?.description) }))
      .filter((x: { label: string }) => x.label),
    multiSelect: false,
  }))
  return {
    ask: questionAsk(qs, t('有一个问题需要你回答')),
    // 拒绝（用户不答）交回空答案：模型照「用户没回答」处理，不当成工具出错。
    // 拒绝带了话的（「提问」关着时面板的自动作答：问题没交给用户、请自己定）写进第一个问题的回答：
    // 以前这句话被丢掉，模型只拿到一组空答案，不知道是用户没答还是根本没问到用户
    answer: (r) => ({
      answers: Object.fromEntries(
        raw.map((q, i) => [
          str(q?.id),
          { answers: r.allow ? (answerAt(r, i) ? [answerAt(r, i)] : []) : i === 0 && r.message ? [r.message] : [] },
        ]),
      ),
    }),
  }
}

type Field = { key: string; kind: 'string' | 'number' | 'integer' | 'boolean' | 'enum'; values: string[] }

/** 表单里的一个字段换成一个问题：枚举、布尔给选项，其余让用户自己填 */
function fieldQuestion(key: string, s: any): { q: AskQuestion; f: Field } {
  const title = str(s?.title) || key
  const desc = str(s?.description)
  const titled: { const: string; title: string }[] = Array.isArray(s?.oneOf) ? s.oneOf : []
  const values: string[] = titled.length
    ? titled.map((o) => str(o?.const))
    : Array.isArray(s?.enum)
      ? s.enum.map(String)
      : s?.type === 'boolean'
        ? ['true', 'false']
        : []
  const labels: string[] = titled.length
    ? titled.map((o) => str(o?.title) || str(o?.const))
    : Array.isArray(s?.enumNames)
      ? s.enumNames.map(String)
      : s?.type === 'boolean'
        ? [t('是'), t('否')]
        : values
  const kind: Field['kind'] = values.length && s?.type !== 'boolean' ? 'enum' : (s?.type ?? 'string')
  return {
    q: {
      header: title,
      question: desc ? `${title}：${desc}` : title,
      options: labels.map((label) => ({ label, description: '' })),
      multiSelect: false,
    },
    f: { key, kind, values },
  }
}

/** 用户的回答换回字段的值：选项按显示名找回原值，数字、布尔按类型转；转不了的不填 */
function fieldValue(f: Field, labels: string[], got: string): unknown {
  if (!got) return undefined
  const at = labels.indexOf(got)
  const v = at >= 0 && f.values[at] !== undefined ? f.values[at] : got
  if (f.kind === 'boolean') return v === 'true' ? true : v === 'false' ? false : undefined
  if (f.kind === 'number' || f.kind === 'integer') {
    const n = Number(v)
    return Number.isFinite(n) ? (f.kind === 'integer' ? Math.trunc(n) : n) : undefined
  }
  return v
}

/** MCP elicitation（Codex 的 McpServerElicitationRequestParams） */
export function elicitationAsk(p: any): { ask: Ask; answer: (r: AskReply) => unknown } {
  const server = str(p?.serverName)
  const message = str(p?.message)
  const decline = { action: 'decline', content: null, _meta: null }
  // 要用户去网页上完成（登录、授权）：给链接，用户点完成了再回 accept
  if (p?.mode === 'url') {
    const done = t('已完成')
    return {
      ask: {
        kind: 'question',
        title: message || t('MCP 服务「{server}」请你打开链接完成操作', { server }),
        detail: [str(p?.url), server && t('来自 MCP 服务：{server}', { server })].filter(Boolean).join('\n\n'),
        options: [done, t('取消')],
      },
      answer: (r) =>
        r.allow && (r.answer ?? r.answers?.[0]) === done
          ? { action: 'accept', content: null, _meta: null }
          : { action: 'cancel', content: null, _meta: null },
    }
  }
  const props: Record<string, any> = p?.requestedSchema?.properties ?? {}
  const parts = Object.entries(props).map(([k, s]) => fieldQuestion(k, s))
  // 没有字段的表单就是一次确认：问「同意 / 不同意」
  if (!parts.length) {
    const yes = t('同意')
    return {
      ask: {
        kind: 'question',
        title: message || t('MCP 服务「{server}」请你确认', { server }),
        detail: server ? t('来自 MCP 服务：{server}', { server }) : '',
        options: [yes, t('不同意')],
      },
      answer: (r) =>
        r.allow && (r.answer ?? r.answers?.[0]) === yes ? { action: 'accept', content: {}, _meta: null } : decline,
    }
  }
  const qs = parts.map((x) => x.q)
  const ask = questionAsk(qs, message)
  // 第一个问题的标题换成 MCP 服务的说明，字段名放到问题里：卡片上先看到「谁、为什么要」
  if (message) ask.title = message
  ask.detail = [server && t('来自 MCP 服务：{server}', { server }), parts.length > 1 ? '' : parts[0].q.question]
    .filter(Boolean)
    .join('\n\n')
  return {
    ask,
    answer: (r) => {
      if (!r.allow) return decline
      const content: Record<string, unknown> = {}
      parts.forEach(({ q, f }, i) => {
        const v = fieldValue(
          f,
          q.options.map((o) => o.label),
          answerAt(r, i),
        )
        if (v !== undefined) content[f.key] = v
      })
      return { action: 'accept', content, _meta: null }
    },
  }
}

/**
 * Codex 自己为「要不要运行这个 MCP 工具」发的确认：走的也是 elicitation，靠 _meta.codex_approval_kind 认。
 * 它是授权不是提问：当成提问时，「提问」关着的对话会被自动答成不同意，面板的工具全部报
 * 「user rejected MCP tool call」（2026-12-18 用户导出的对话里 5 次面板工具调用全被拒）。
 * 所以换成和 Claude Code 一样的工具授权请求，走统一的授权卡和「本对话不再询问」
 */
export function mcpApprovalAsk(p: any): { ask: Ask; answer: (r: AskReply) => unknown } {
  const server = str(p?.serverName)
  const tool = str(p?._meta?.tool_name)
  const name = `mcp__${server}__${tool}`
  const params = p?._meta?.tool_params
  const action = params?.action
  let detail = ''
  if (params && typeof params === 'object' && Object.keys(params).length) detail = JSON.stringify(params, null, 2)
  return {
    ask: {
      kind: 'tool',
      title: t('使用工具：{name}', { name }),
      detail,
      // 和 Claude Code 的工具授权同一种规则键：用 action 分动作的工具按动作记，放行「看」不等于放行「删」
      rule: toolRule(typeof action === 'string' && /^[\w.-]{1,40}$/.test(action) ? `${name}:${action}` : name),
    },
    answer: (r) =>
      r.allow ? { action: 'accept', content: {}, _meta: null } : { action: 'decline', content: null, _meta: null },
  }
}

/** 按请求的方法名挑：不是这两种要输入的请求时返回 undefined */
export function codexAsk(method: string, p: any): { ask: Ask; answer: (r: AskReply) => unknown } | undefined {
  if (method === 'item/tool/requestUserInput') return userInputAsk(p)
  if (method === 'mcpServer/elicitation/request')
    return p?._meta?.codex_approval_kind === 'mcp_tool_call' ? mcpApprovalAsk(p) : elicitationAsk(p)
  return undefined
}

/**
 * 认出要输入的请求就发成 ask 事件，返回是否处理了（从 codex.ts 的适配器里拆出来：那个函数到了行数上限）。
 * 授权类的（运行 MCP 工具）拒绝后和命令审批一样走 decided 补一句提醒；提问的回答原样交回
 */
export function emitCodexAsk(
  method: string,
  p: any,
  io: {
    emit: (ev: CliEvent) => void
    answer: (result: unknown) => void
    decided: (r: AskReply, send: () => void) => void
  },
): boolean {
  const q = codexAsk(method, p)
  if (!q) return false
  io.emit({
    type: 'ask',
    ...q.ask,
    reply: (r) => (q.ask.kind === 'question' ? io.answer(q.answer(r)) : io.decided(r, () => io.answer(q.answer(r)))),
  })
  return true
}
