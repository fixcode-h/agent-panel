import { commandRule, editDiff, fileRule, toolRule } from '../../../shared/allow-rules.ts'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { t } from '../../../shared/i18n.ts'
import { getCli } from '../../../shared/clis.ts'
import { toolKindOf } from '../../../shared/hooks/index.ts'
import { clipDetail, oneLine, type CliEvent, type Parser } from '../parsers.ts'
import type { RpcAdapter, RpcContext } from './types.ts'
import { CLAUDE_CONTEXT_IDS, CLAUDE_CONTEXT_NAMES, type ContextSnapshot } from '../../../shared/context-breakdown.ts'

/** 要上下文细分最多等多久：summary 是本地算的，正常几十毫秒；老版本不认这个请求会马上回错误 */
const CONTEXT_TIMEOUT_MS = 3000

/**
 * Claude Code 的控制协议：任务描述是 stdin 上的一条 user 消息，审批请求是 control_request（can_use_tool），
 * 回 control_response；执行中插话是再写一条 user 消息（priority next），中断是 control_request（interrupt）。
 */
export function claudeAdapter(o: {
  cwd: string
  input: string
  images?: string[]
  parse: Parser
  /** 开会话前先发的控制请求（CLI 定义 rpc.handshake 里条件成立的 record），例如打开快速模式 */
  controls?: Record<string, unknown>[]
}): RpcAdapter {
  let steered = false
  // 这一轮有没有在开头要过一次上下文细分（见 message）
  let early = false
  const respond = (ctx: RpcContext, requestId: string, response: object) =>
    ctx.send({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } })

  return {
    start(ctx) {
      // 控制请求的回复（control_response）在 message 里直接丢掉：开不了时 CLI 照常按普通速度回复
      for (const r of o.controls ?? []) ctx.send({ ...r, request_id: randomUUID() })
      ctx.send({ type: 'user', message: { role: 'user', content: withImages(o.input, o.images) } })
      // Claude Code 的「请求开始」（message_start）要等模型回出第一段才到：交出去的时间由面板自己记，首包等待从这里算
      ctx.emit({ type: 'sent' })
    },
    message(ctx, m) {
      // 审批的回答不需要面板再处理
      if (m.type === 'control_response') return
      // 插过话：这一轮结束后 CLI 可能接着处理插进来的要求，有新输出就先不关
      ctx.hold()
      // 这一轮第一次有输出时先要一次细分：没人看着的对话（子对话、后台跑的）回复完就关进程，
      // 结尾那次请求一定落空，会话栏只能退回本地估算，Skill 只列得出项目目录里那几个、MCP 工具只算面板的
      // （2026-11-20 用户看到子对话 Skill 只有 1 个、父对话 34 个）。开头这份里技能、工具、说明文件都是准的，
      // 之后新增的消息由会话栏记成「上次细分以来」。
      // 等到 init 之后再要：带 --name 时第一条是 session_title_changed，那时 CLI 还没定好自动压缩的触发点，
      // 报的是 96.7 万，init 之后才是真的 36.7 万（2.1.357 实测）
      if (!early && (m.type !== 'system' || m.subtype === 'init')) {
        early = true
        void contextSnapshot(ctx).then((snapshot) => snapshot && ctx.emit({ type: 'context', snapshot }))
      }
      for (const ev of o.parse(m)) {
        // 结果由 finish 统一发，避免和解析出来的一条重复。
        // 进程留着（保活）时再要一次上下文细分，会话栏按它分块；一次性的执行这时 stdin 已经关了，请求直接落空。
        // 不能等细分回来再结束这一轮：CLI 发完结果就退出时会被当成「没完成这一轮」
        if (ev.type === 'result') {
          void ctx.finish(ev.ok, ev.error, steered ? 2500 : 0, ev.stopReason)
          void contextSnapshot(ctx).then((snapshot) => snapshot && ctx.emit({ type: 'context', snapshot }))
        } else ctx.emit(ev)
      }
    },
    request(ctx, m) {
      if (m.request?.subtype !== 'can_use_tool')
        return ctx.send({
          type: 'control_response',
          response: { subtype: 'error', request_id: m.request_id, error: '面板不支持这个请求' },
        })
      const name = String(m.request.tool_name ?? '')
      const input = m.request.input ?? {}
      ctx.emit({
        type: 'ask',
        ...claudeAsk(name, input),
        ...(typeof m.request.tool_use_id === 'string' ? { toolId: m.request.tool_use_id } : {}),
        reply: (r) =>
          respond(
            ctx,
            m.request_id,
            r.allow
              ? { behavior: 'allow', updatedInput: claudeAnswer(name, input, r.answer, r.answers) }
              : {
                  behavior: 'deny',
                  // 提醒（别原样重试、被拒多次停下来问）跟在拒绝的话后面，CLI 把整段作为工具结果交给模型，这一轮里就能看到
                  message: [r.message ?? (r.answer ? `用户拒绝了：${r.answer}` : '用户拒绝了这个操作'), r.advice]
                    .filter(Boolean)
                    .join('\n'),
                },
          ),
      })
    },
    next(ctx, text) {
      // 这一轮结束后的下一轮：和插话一样是 user 消息，但不带 priority（那是执行中插到当前轮），
      // CLI 在这条消息到达时开新一轮
      steered = false
      early = false
      ctx.send({ type: 'user', message: { role: 'user', content: text } })
      ctx.emit({ type: 'sent' })
    },
    async steer(ctx, text) {
      steered = true
      ctx.send({ type: 'user', message: { role: 'user', content: text }, priority: 'next', parent_tool_use_id: null })
      return true
    },
    interrupt(ctx) {
      ctx.send({ type: 'control_request', request_id: randomUUID(), request: { subtype: 'interrupt' } })
      return true
    },
    isRequest: (m) => m?.type === 'control_request',
    // 面板发出去的控制请求（get_context_usage）的回复：request_id 在 response 里
    correlate: (m) => (m?.type === 'control_response' ? m.response?.request_id : undefined),
  }
}

/**
 * 向 Claude Code 要这个会话的上下文细分（控制协议 get_context_usage，detail=summary：
 * 按上一次回复的用量和本地估算，不额外调接口）。版本太老不支持、出错、超时都返回 undefined
 */
async function contextSnapshot(ctx: RpcContext): Promise<ContextSnapshot | undefined> {
  const reply = await ctx
    .request(
      { type: 'control_request', request: { subtype: 'get_context_usage', detail: 'summary' } },
      { idField: 'request_id', id: randomUUID(), timeoutMs: CONTEXT_TIMEOUT_MS },
    )
    .catch(() => undefined)
  return reply?.response?.subtype === 'success' ? claudeContextSnapshot(reply.response.response) : undefined
}

/** get_context_usage 的回复换成面板的快照：类别按 id 归到共用的分类（新版本只有 name），认不出的类别丢掉 */
export function claudeContextSnapshot(r: any, at = new Date().toISOString()): ContextSnapshot | undefined {
  if (!r || !Array.isArray(r.categories) || !(r.maxTokens > 0)) return undefined
  const rows = r.categories.flatMap((c: any) => {
    const key = CLAUDE_CONTEXT_IDS[c?.id] ?? CLAUDE_CONTEXT_NAMES[c?.name]
    return key && typeof c.tokens === 'number' ? [{ key, tokens: Math.max(0, c.tokens) }] : []
  })
  const used = rows
    .filter((x: { key: string }) => !['buffer', 'free', 'mcpDeferred', 'systemDeferred'].includes(x.key))
    .reduce((n: number, x: { tokens: number }) => n + x.tokens, 0)
  const list = (xs: unknown) => (Array.isArray(xs) ? xs : [])
  return {
    at,
    used,
    window: r.maxTokens,
    ...(r.isAutoCompactEnabled !== false && r.autoCompactThreshold > 0 ? { compactAt: r.autoCompactThreshold } : {}),
    rows,
    tools: [
      ...list(r.mcpTools).map((x: any) => ({
        name: String(x.name),
        tokens: x.tokens ?? 0,
        deferred: x.isLoaded === false,
      })),
      ...list(r.deferredBuiltinTools)
        .filter((x: any) => !x.isLoaded)
        .map((x: any) => ({ name: String(x.name), tokens: x.tokens ?? 0, deferred: true })),
    ],
    memory: list(r.memoryFiles).map((x: any) => ({ path: String(x.path), tokens: x.tokens ?? 0 })),
    skills: list(r.skills?.skillFrontmatter).map((x: any) => ({ name: String(x.name), tokens: x.tokens ?? 0 })),
    agents: list(r.agents).map((x: any) => ({ name: String(x.agentType), tokens: x.tokens ?? 0 })),
  }
}

/** Claude Code 要确认的工具调用，换成给用户看的一句话 */
export function claudeAsk(name: string, input: any): Omit<Extract<CliEvent, { type: 'ask' }>, 'reply' | 'type'> {
  const str = (v: unknown) => (typeof v === 'string' ? v : '')
  if (name === 'AskUserQuestion') {
    const qs = (Array.isArray(input?.questions) ? input.questions : []).map((q: any) => ({
      header: str(q?.header),
      question: str(q?.question),
      options: (Array.isArray(q?.options) ? q.options : [])
        .map((x: any) => ({ label: str(x?.label), description: str(x?.description) }))
        .filter((x: { label: string }) => x.label),
      multiSelect: !!q?.multiSelect,
    }))
    const q = qs[0] ?? { header: '', question: '', options: [] }
    return {
      kind: 'question',
      title: q.question || t('有一个问题需要你回答'),
      detail: q.header,
      options: q.options.map((x: { label: string }) => x.label),
      questions: qs.length ? qs : undefined,
    }
  }
  // 只读规划（权限选「只读规划」）做完后的方案：请用户批准再动手。以前落到通用的「使用工具：ExitPlanMode」，
  // 卡片上是一段 JSON，看不出是在问要不要按方案开始改。批准后 Claude Code 自己切出规划模式；每次都问，不给「一直允许」
  if (name === 'ExitPlanMode')
    return {
      kind: 'tool',
      title: t('Agent 规划好了，按这个方案开始改？'),
      detail: str(input.plan),
    }
  // 跑命令、改文件的工具名按 CLI 定义的 toolNames 认（Windows 上跑命令还有 PowerShell），不在这里另写一份名单
  const kind = toolKindOf(getCli('claude')?.hooks, name)
  if (kind === 'shell')
    return {
      kind: 'command',
      title: t('运行命令：{cmd}', { cmd: oneLine(str(input.command)) }),
      detail: str(input.description),
      rule: commandRule(str(input.command)),
      command: str(input.command),
    }
  if (kind === 'edit') {
    const file = str(input.file_path || input.notebook_path)
    // 要改的内容一起交给审批卡：以前只有文件名，用户只能凭名字决定允不允许
    const edits =
      name === 'Write'
        ? [{ old: '', new: str(input.content) }]
        : name === 'MultiEdit'
          ? (Array.isArray(input.edits) ? input.edits : []).map((e: any) => ({
              old: str(e?.old_string),
              new: str(e?.new_string),
            }))
          : name === 'Edit'
            ? [{ old: str(input.old_string), new: str(input.new_string) }]
            : [{ old: '', new: str(input.new_source) }]
    return {
      kind: 'file',
      title: name === 'Write' ? t('写入文件：{file}', { file }) : t('修改文件：{file}', { file }),
      detail: '',
      diff: editDiff(file, edits),
      rule: fileRule(file),
    }
  }
  // 查找、读文件的工具（Glob、Grep、Read）只在要看项目外的目录时才来问：标成只读，面板直接允许（server/grants/auto.ts）
  if (kind === 'read') {
    const what = oneLine(str(input.file_path || input.pattern || input.path))
    return {
      kind: 'tool',
      title: t('使用工具：{name}', { name: what ? `${name} ${what}` : name }),
      detail: clipDetail(JSON.stringify(input, null, 2)),
      rule: toolRule(name),
      readOnly: true,
    }
  }
  if (name === 'WebFetch')
    return {
      kind: 'tool',
      title: t('访问网页：{url}', { url: str(input.url) }),
      detail: str(input.prompt),
      rule: toolRule(name),
    }
  return {
    kind: 'tool',
    title: t('使用工具：{name}', { name }),
    detail: clipDetail(JSON.stringify(input, null, 2)),
    // 一个工具用 action 分动作的（MCP 工具常见：ue_asset 的 list 和 delete）按动作记，放行「看」不等于放行「删」
    rule: toolRule(
      typeof input?.action === 'string' && /^[\w.-]{1,40}$/.test(input.action) ? `${name}:${input.action}` : name,
    ),
  }
}

/** 允许时交回给 CLI 的参数：问题要带上用户的回答（一次问了几个时每个问题一条） */
function claudeAnswer(name: string, input: any, answer?: string, answers?: string[]) {
  if (name !== 'AskUserQuestion' || (!answer && !answers?.length)) return input
  const qs: any[] = Array.isArray(input?.questions) ? input.questions : []
  const got = answers?.length ? answers : [answer ?? '']
  const map = Object.fromEntries(qs.map((q, i) => [String(q?.question ?? ''), got[i] ?? '']).filter(([, v]) => v))
  return { ...input, answers: { ...(input.answers ?? {}), ...map } }
}

/** Claude Code 的用户消息：有图片时把图片（base64）跟文字放在一起，模型直接看得到 */
function withImages(text: string, images: string[] | undefined) {
  const blocks = (images ?? []).flatMap((p) => {
    const ext = p.split('.').pop()?.toLowerCase() ?? ''
    const media = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }[ext]
    if (!media) return []
    try {
      return [
        { type: 'image', source: { type: 'base64', media_type: media, data: readFileSync(p).toString('base64') } },
      ]
    } catch {
      return []
    }
  })
  return blocks.length ? [{ type: 'text', text }, ...blocks] : text
}
