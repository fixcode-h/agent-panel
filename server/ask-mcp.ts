import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import type { AskQuestion } from '../shared/schema.ts'
import { askMeta } from '../shared/away.ts'
import { ASK_FORMAT } from '../shared/tasks/ask-layout.ts'
import type { AskReply, CliEvent } from './exec/parsers.ts'
import type { Orchestra } from '../shared/engine/host.ts'
import { callOrchTool, orchTools, waitsLong } from './orch-mcp.ts'
import { APP_TOOLS, callAppTool } from './app-actions/mcp.ts'
import { MORE_TOOLS, moreTools, ORCH_CORE_TOOLS, splitDeferred } from '../shared/panel-tools.ts'
import type { ActionCaller } from './app-actions/registry.ts'
import { log } from './log.ts'
import { withPanelGuides } from './mcp-catalog/guides.ts'
import { noteMounted } from './mcp-catalog/last-run.ts'
import { PANEL_SUMMARY } from '../shared/mcp-catalog/panel-guides.ts'
import { answerHook, type BridgeHook } from './hooks/bridge.ts'
import { proxiedTools, type ProxySession } from './mcp-proxy/session.ts'
import { serveProxied } from './mcp-proxy/serve.ts'

/** 这一轮的清单里三件核心编排工具都在：Pi 桥接据此核对清单完整 */
export const orchCore = (orch: { name: string }[]) => ORCH_CORE_TOOLS.every((n) => orch.some((x) => x.name === n))

/**
 * 给没有「向用户提问」通道的 CLI（无界面运行的 Command Code）一个提问工具：
 * 面板起一个只在这一轮有效的 MCP 服务，工具 ask_user 一直等到用户在页面上回答，再把回答交回给模型。
 * Claude Code、Codex 有自己的提问协议，不走这里。
 *
 * 同一轮里还能挂上 read_user_notes：CLI 没有插话协议时（见 CLI 配置的 notes），
 * 用户在它执行中发的要求会直接记进对话并登记给它，模型用这个工具取走；这一轮结束还没取走的，
 * 面板会马上开新一轮接着处理。
 *
 * 对话页开着时再挂上 wait_user_message：模型回复完调用它停在进程里等用户下一句，
 * 面板把新消息直接作为工具结果交回去，不用结束进程再 --resume。
 *
 * 编排工具（派子 Agent、分派子对话、和父对话通讯、认领文件，见 orch-mcp.ts）也挂在这同一个服务上：
 * 一次调用只给 CLI 一个面板 MCP，少一个连接，配置文件里也只多一项。
 */

type AskEvent = Extract<CliEvent, { type: 'ask' }>
export type Ask = (ev: AskEvent) => void

/** 长等待（提问、等下一句）期间定期往流里写一行注释当心跳，免得 HTTP 客户端判定连接空闲 */
const HEARTBEAT_MS = 20_000
/**
 * 会等很久的工具：走流式响应带心跳。这里两个是本文件自己的；面板工具在注册表上标 waits
 * （wait_agents 一次可能等到子任务全部结束，custom_tool 的保存弹窗、ask_push 等用户点卡片）
 */
const LONG_TOOLS = ['ask_user', 'wait_user_message']
const isLong = (name: unknown) => typeof name === 'string' && (LONG_TOOLS.includes(name) || waitsLong(name))

// 模块状态：会话，跟着进程或连接一起没
const sessions = new Map<
  string,
  {
    ask?: Ask
    notes?: () => string[]
    /** 等用户在这个对话里的下一句；用户离开时返回空 */
    wait?: () => Promise<string | null>
    /** 编排工具：工作流节点和对话的调用才有 */
    orch?: Orchestra
    /** 操控软件的动作（app_actions / app_do）：对话的调用才有，值是调用者 */
    app?: ActionCaller
    onTools?: (listed: { name: string; chars: number }[], deferred: { name: string; chars: number }[]) => void
    /** 钩子（ADR 0049）：CLI 经 /ask/:token/hook 问；没有时一律放行 */
    hook?: BridgeHook
    /** 外部服务代理（ADR 0085）：代理的外部工具收在 more_tools 后面 */
    proxy?: ProxySession
    pending: Set<(r: AskReply) => void>
  }
>()

export const TOOL = {
  name: 'ask_user',
  description:
    '向用户提问并等他在界面上回答。只用来让用户拿主意：做选择、补充他脑子里的信息、确认方向，不要把问题写成普通文字。要用户离开对话去做一件事（跑一次、复现、在设备上看效果、给只在他手里的文件或日志）用 request_user_action，不要把「你去做……再发回来」写成选项。一次可以问几个相关的问题。' +
    ASK_FORMAT +
    '推荐的同时把 recommended 写成它的序号、按实际情况写 reversible。' +
    '问题本身可以同时选好几项时（例如「现在修哪些」「要包含哪些」「要改哪几个文件」），必须把 multiSelect 设为 true：界面会变成方框、可以多选，标题后面也会标出「多选」。只有一个答案能选时才用单选（不写或 false）。',
  inputSchema: {
    type: 'object',
    properties: {
      questions: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            header: { type: 'string', description: '问题的短标题（几个字）' },
            question: { type: 'string', description: '第一句是要用户定的事；空一行写为什么问；证据放 <details>' },
            options: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  label: { type: 'string' },
                  description: {
                    type: 'string',
                    description: '第一行写选了会怎样；对照已定要求的每条一行，以 ✓ 或 ✕ 开头',
                  },
                },
                required: ['label'],
              },
            },
            multiSelect: {
              type: 'boolean',
              description:
                '问题可以同时选好几项时为 true（例如「现在修哪些」「要包含哪些」）。为 true 时界面按多选显示，用户能勾选多个选项',
            },
            recommended: {
              type: 'integer',
              description: '你推荐的是 options 里的第几个（从 0 数）。有推荐就写上',
            },
            reversible: {
              type: 'boolean',
              description:
                '选错了之后改回来不费事、没有不可挽回的后果时为 true（例如命名、先做哪一步、用哪种写法）。' +
                '涉及删除、推送、发布、花钱、改用户数据这类做了就收不回的，写 false。' +
                '用户开着「我不在」时，同时写了 recommended 且 reversible 为 true 的问题会由面板按你的推荐直接选好',
            },
          },
          required: ['question'],
        },
      },
    },
    required: ['questions'],
  },
}

const str = (v: unknown) => (typeof v === 'string' ? v : '')

/** 执行中取用户补充的工具：只在 CLI 没有插话协议、本轮挂了补充通道时给（见 CLI 配置的 notes） */
export const NOTES_TOOL = {
  name: 'read_user_notes',
  description:
    '取用户在你这轮执行中补充的信息。开始动手前先调用一次；做比较久的事（跑命令、改多处文件、等测试）中间也每隔一会儿调用一次。' +
    '取到后先判断它和当前任务的关系：相关的按它调整方向继续，无关的先记下，做完手上的事再处理，不要从头重做。' +
    '取过的不会再给；暂时没有时会等几秒再回答「没有新的补充」，这时继续做手上的事，过一会儿可以再调用。',
  inputSchema: { type: 'object', properties: {} },
}

/** 回复完停在进程里等用户下一句的工具：对话页开着时才有，避免每句话都重新 --resume */
export const WAIT_TOOL = {
  name: 'wait_user_message',
  description:
    '等用户在这个对话里的下一条消息。只在用户要的事已经全部做完、或者需要用户拿主意时调用；还有没做完的步骤就不要调用，直接接着做。' +
    '用户发来消息时返回消息内容，接着处理；返回「用户已经离开了这个对话」时结束本轮，不要继续做别的事。',
  inputSchema: { type: 'object', properties: {} },
}

/** 模型传来的参数整理成面板的问题；也认只问一个问题的简单写法 */
export function toQuestions(a: any): AskQuestion[] {
  const list = Array.isArray(a?.questions) ? a.questions : a?.question ? [a] : []
  return list
    .map((q: any) => ({
      header: str(q?.header),
      question: str(q?.question),
      options: (Array.isArray(q?.options) ? q.options : [])
        .map((x: any) =>
          typeof x === 'string'
            ? { label: x, description: '' }
            : { label: str(x?.label), description: str(x?.description) },
        )
        .filter((x: { label: string }) => x.label),
      multiSelect: !!q?.multiSelect,
      // 「我不在」模式只按这两个字段替用户选（shared/away.ts）
      ...askMeta(q),
    }))
    .filter((q: AskQuestion) => q.question)
    .slice(0, 6)
}

async function callAsk(s: NonNullable<ReturnType<typeof sessions.get>>, args: unknown) {
  const ask = s.ask
  if (!ask) return { content: [{ type: 'text', text: '这一轮没有提问通道' }], isError: true }
  const qs = toQuestions(args)
  if (!qs.length) return { content: [{ type: 'text', text: 'questions 是空的，每个问题要写 question' }], isError: true }
  const reply = await new Promise<AskReply>((resolve) => {
    s.pending.add(resolve)
    ask({
      type: 'ask',
      kind: 'question',
      title: qs[0].question,
      detail: qs[0].header,
      options: qs[0].options.map((x) => x.label),
      questions: qs,
      reply: resolve,
    })
  })
  if (!reply.allow)
    return {
      content: [
        { type: 'text', text: reply.message ?? (reply.answer ? `用户拒绝了：${reply.answer}` : '用户没有回答') },
      ],
    }
  const got = reply.answers?.length ? reply.answers : [reply.answer ?? '']
  return {
    content: [
      { type: 'text', text: `用户的回答：\n${qs.map((q, i) => `${q.question} → ${got[i] ?? ''}`).join('\n')}` },
    ],
  }
}

/** 没有补充时等一会儿再回答：用户可能在模型检查之后的几秒里发来补充 */
const NOTES_WAIT_MS = 5000

/** 取执行中的补充：拿到的同时交出去，之后再取只给新的 */
async function callNotes(s: NonNullable<ReturnType<typeof sessions.get>>) {
  let list = s.notes?.() ?? []
  const until = Date.now() + NOTES_WAIT_MS
  while (!list.length && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 250))
    list = s.notes?.() ?? []
  }
  return { content: [{ type: 'text', text: list.length ? list.join('\n\n') : '没有新的补充' }] }
}

type ToolChars = { name: string; chars: number }
/** 一个工具定义交给 CLI 时的字数：名字、标题、说明和参数的 JSON */
const toolChars = (x: { name: string; title?: string; description?: string; inputSchema?: unknown }): ToolChars => ({
  name: x.name,
  chars:
    x.name.length + (x.title?.length ?? 0) + (x.description?.length ?? 0) + JSON.stringify(x.inputSchema ?? {}).length,
})

/**
 * 面板直接列出的工具都标「始终加载」（MCP 工具的 _meta，不认的 CLI 忽略）：
 * Claude Code 打开工具搜索时默认把所有 MCP 工具藏到 ToolSearch 后面，连每轮收尾的 end_turn 也要先搜一次才能调，
 * 对话里就多出一条莫名的「查询 MCP 工具」。用户设置、托管配置都可能把 ENABLE_TOOL_SEARCH 重新打开，
 * 只靠启动环境变量关不住，所以在工具上标。不常用的本来就收在 more_tools 后面，这里只有面板挑过的那些
 */
const ALWAYS_LOAD = 'anthropic/alwaysLoad'
const alwaysLoad = <T extends object>(t: T) => ({
  ...t,
  _meta: { ...(t as { _meta?: Record<string, unknown> })._meta, [ALWAYS_LOAD]: true },
})

/** 请求里 CLI 给的进度令牌（MCP 的 params._meta.progressToken）；没给返回 undefined */
const progressTokenOf = (m: any): string | number | undefined => {
  const t = m?.params?._meta?.progressToken
  return typeof t === 'string' || typeof t === 'number' ? t : undefined
}

async function handle(s: NonNullable<ReturnType<typeof sessions.get>>, msg: any, signal?: AbortSignal) {
  if (msg?.id === undefined || msg?.id === null) return undefined
  const reply = (result: unknown) => ({ jsonrpc: '2.0', id: msg.id, result })
  const orch = s.orch ? orchTools(s.orch) : []
  // 说明后面补上声明里的「什么时候用 / 不要用」（shared/mcp-catalog/panel-guides.ts），设置 →「MCP」显示的是同一份
  const all = withPanelGuides([
    ...(s.ask ? [TOOL] : []),
    ...(s.notes ? [NOTES_TOOL] : []),
    ...(s.wait ? [WAIT_TOOL] : []),
    ...orch,
    ...(s.app ? APP_TOOLS : []),
  ])
  // 不常用的工具不直接列出，收进 more_tools（见 shared/panel-tools.ts 的 DEFERRED_TOOLS）：
  // 工具说明每个会话都要整份带着，父对话一次二十多个、上万字，大多数一轮都用不到
  // 父对话模式额外收起来的（全能对话平时用不到的管子对话工具，shared/parent-modes 的 deferTools）
  const { listed: tools, deferred } = splitDeferred(all, s.proxy ? proxiedTools(s.proxy) : [], s.orch?.deferTools)
  const call = async (name: string, args: any): Promise<unknown> => {
    if (name === TOOL.name && s.ask) return callAsk(s, args)
    if (name === NOTES_TOOL.name && s.notes) return callNotes(s)
    if (s.orch && orch.some((x) => x.name === name))
      return callOrchTool(s.orch, name, args, signal, { progress: progressTokenOf(msg) !== undefined })
    if (s.app && APP_TOOLS.some((x) => x.name === name)) return callAppTool(s.app, name, args)
    if (name === WAIT_TOOL.name && s.wait) {
      const text = await s.wait()
      return { content: [{ type: 'text', text: text ?? '用户已经离开了这个对话，本轮到此结束。' }] }
    }
    return { content: [{ type: 'text', text: `没有这个工具：${name}` }], isError: true }
  }
  switch (msg.method) {
    case 'initialize':
      return reply({
        protocolVersion: msg.params?.protocolVersion ?? '2025-03-26',
        // 额外告诉桥接扩展这一轮挂没挂编排工具：它据此决定要不要核对核心工具。
        // 压缩轮、原生审查轮只挂提问工具（见 runner 里 def.mcp && !op），清单里本来就没有核心编排工具，
        // 不声明这一项的话扩展只能按服务名猜，会把这种正常情况报成「工具清单不完整」（见 shared/clis/pi.json 的扩展）。
        // 值必须是对象：MCP 的 capabilities.experimental 是 Record<string, object>，写成布尔值
        // Claude Code（2.1.226 起按 zod 校验）会判整个握手失败、一个工具都不注册。
        // 按这一轮真实的清单现算、不认身份（ADR 0038）：Chat 模式没有扩展核对的三件核心工具，声明成有的话
        // Pi 会报「工具清单不完整」；以后哪个身份少给了核心工具，握手也自动跟着变
        capabilities: { tools: {}, experimental: { orchestration: { enabled: orchCore(orch) } } },
        serverInfo: { name: 'agent-panel', version: '1.0.0' },
        // 服务级说明（MCP 的 instructions）：读它的 CLI 能先知道这个服务管什么；不读的照旧靠工具说明和提示词
        instructions: PANEL_SUMMARY,
      })
    case 'ping':
      return reply({})
    case 'tools/list':
      // 会话栏的上下文细分按这份算 MCP 工具占了多少（见 shared/context-breakdown.ts）
      s.onTools?.(tools.map(toolChars), deferred.map(toolChars))
      // 设置 →「MCP」的总览显示上一次真实对话挂上了几个（只有对话才带调用者）
      if (s.app) noteMounted(s.app.taskId, 'agent-panel', tools.length + deferred.length - (deferred.length ? 1 : 0))
      return reply({ tools: tools.map(alwaysLoad) })
    case 'tools/call': {
      const name = String(msg.params?.name ?? '')
      const args = msg.params?.arguments ?? {}
      // 工具里面板自己出错（写盘失败等）：如实告诉 Agent 这一步没做成，不能让它以为已经记下了
      const safe = async (n: string, a: unknown) => {
        try {
          return await call(n, a)
        } catch (e) {
          log.error('mcp', '面板工具出错', { tool: n, error: (e as Error).message })
          return {
            content: [{ type: 'text', text: `面板出错，这一步没有做成：${(e as Error).message}` }],
            isError: true,
          }
        }
      }
      // 经 more_tools 调代理的外部工具（ADR 0085）：由代理回答，不是的交回面板自己的 more_tools
      const px =
        name === MORE_TOOLS
          ? serveProxied(
              s.proxy,
              deferred.map((t) => t.name),
              args,
              signal,
              s.orch?.noteRoute,
            )
          : undefined
      if (px) return reply(await px)
      if (name === MORE_TOOLS && deferred.length) {
        const r = moreTools(deferred, args)
        return reply('call' in r ? await safe(r.call, r.args) : r)
      }
      // 收起来的工具直接按名字调也照样执行：保活的旧进程、记住了工具名的模型都会这么调
      return reply(await safe(name, args))
    }
    default:
      return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `不支持 ${msg.method}` } }
  }
}

/**
 * 开一个面板工具通道：url 交给 CLI，close 在这一轮结束时调用（还没回答的问题作废）。
 * ask 是向用户提问；notes 取用户在这轮执行中补充的信息（CLI 没有插话协议时用）；
 * wait 等用户在这个对话里的下一句；orch 是编排工具；app 是操控软件的动作（调用者）。都不给就别开
 */
export function openAskBridge(o: {
  ask?: Ask
  notes?: () => string[]
  wait?: () => Promise<string | null>
  orch?: Orchestra
  app?: ActionCaller
  /** CLI 取了工具清单：直接列出的和收进 more_tools 的各自多少字 */
  onTools?: (listed: ToolChars[], deferred: ToolChars[]) => void
  hook?: BridgeHook
  proxy?: ProxySession
}) {
  const token = randomUUID()
  const s = { ...o, pending: new Set<(r: AskReply) => void>() }
  sessions.set(token, s)
  const port = Number(process.env.PORT ?? 8787)
  return {
    url: `http://127.0.0.1:${port}/api/mcp/ask/${token}`,
    close: () => {
      sessions.delete(token)
      for (const r of s.pending) r({ allow: false, message: '这一轮已经结束了' })
    },
  }
}

export function askMcpApi() {
  return new Hono()
    .post('/ask/:token', async (c) => {
      const s = sessions.get(c.req.param('token'))
      if (!s) return c.json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: '这一轮已经结束了' } }, 404)
      const body = await c.req.json().catch(() => null)
      const msgs = Array.isArray(body) ? body : [body]
      // 提问、等下一句都可能很久：HTTP 客户端（undici 的 bodyTimeout、Node 的 http 客户端）会因为长时间没有数据
      // 断开请求，所以这些用流式响应，等待期间定期写心跳，有结果后再写回去
      if (msgs.some((m) => m?.method === 'tools/call' && isLong(m?.params?.name)))
        return streamSSE(c, async (stream) => {
          // CLI 断开（工具超时、进程被停）：wait_agents 不再把结果算成已取走，留给下一次或节点结束时交回
          const ac = new AbortController()
          stream.onAbort(() => ac.abort())
          // 带了 progressToken 的调用发真正的进度通知：Claude Code 对 MCP 工具「300 秒没有回应也没有进度」就掐断，
          // SSE 注释行不算进度（2026-11-26 复盘 P1-4：wait_agents 被掐断）。没带的只能写注释保活，由工具自己少等一会儿
          const tokens = msgs.map(progressTokenOf).filter((x) => x !== undefined)
          let ticks = 0
          const beat = setInterval(() => {
            ticks++
            try {
              if (!tokens.length) stream.write(': ping\n\n').catch(() => {})
              for (const progressToken of tokens)
                stream
                  .writeSSE({
                    data: JSON.stringify({
                      jsonrpc: '2.0',
                      method: 'notifications/progress',
                      params: { progressToken, progress: ticks, message: '还在等' },
                    }),
                  })
                  .catch(() => {})
            } catch {}
          }, HEARTBEAT_MS)
          try {
            const outs = (await Promise.all(msgs.map((m) => handle(s, m, ac.signal)))).filter(Boolean)
            for (const out of outs) await stream.writeSSE({ data: JSON.stringify(out) })
          } finally {
            clearInterval(beat)
          }
        })
      const out = Array.isArray(body)
        ? (await Promise.all(body.map((m) => handle(s, m)))).filter(Boolean)
        : await handle(s, body)
      if (!out || (Array.isArray(out) && !out.length)) return c.body(null, 202)
      return c.json(out)
    })
    .post('/ask/:token/hook', async (c) => {
      // 钩子（ADR 0049）：转发脚本、Pi 的扩展、Command Code 的 mod 在模型准备结束、调用工具前后、压缩之后 POST 过来。
      // 任何出错都回「不表态」：钩子坏了不能把对话卡住，CLI 照常往下走，一轮结束后的提醒还会兜底
      const s = sessions.get(c.req.param('token'))
      const body = (await c.req.json().catch(() => null)) as { event?: string; native?: unknown } | null
      if (!s?.hook || !body?.event) return c.json({})
      return c.json(await answerHook(s.hook, body.event, body.native))
    })
    .post('/ask/:token/hook/:event', async (c) => {
      // HTTP 钩子（CLI 定义的 hooks.http）：CLI 直接把原生输入 POST 过来，回的就是它要的输出，不经转发脚本。
      // 回复文字的字段由 answerHook 先丢掉（dropInput），判断照旧只看结构化的事实；出错一律回空对象＝不表态
      const s = sessions.get(c.req.param('token'))
      const native = await c.req.json().catch(() => null)
      if (!s?.hook) return c.json({})
      const r = await answerHook(s.hook, c.req.param('event'), native)
      return c.json((r.output as Record<string, unknown> | undefined) ?? {})
    })
    .get('/ask/:token', (c) => c.body(null, 405))
    .delete('/ask/:token', (c) => c.body(null, 200))
}

// ---- 配置文件：在用户的项目目录里写 MCP 配置，要合并进已有的内容，用完还原 ----

const parseJson = (text: string): unknown => {
  if (!text.trim()) return {}
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

export const merge = (a: any, b: any): any =>
  Array.isArray(a) && Array.isArray(b)
    ? [...new Set([...a, ...b])]
    : a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a)
      ? { ...a, ...Object.fromEntries(Object.entries(b).map(([k, v]) => [k, k in a ? merge(a[k], v) : v])) }
      : b

const held = new Map<string, { count: number; original: string | null }>() // 模块状态：运行时，加进项目 MCP 配置的条目，重启后由启动清扫删掉
/** 同一个文件的读改写排队做：几个子对话共用一个目录时会同时往同一个配置文件里加自己的工具 */
const locks = new Map<string, Promise<unknown>>() // 模块状态：排队，丢了没事
export function lockedFile<T>(file: string, fn: () => Promise<T>) {
  const prev = locks.get(file) ?? Promise.resolve()
  const next = prev.then(fn, fn)
  locks.set(
    file,
    next.catch(() => {}),
  )
  return next
}

/** 这个令牌的面板工具通道还开着（清理项目里留下的面板条目时，正在用的不能删） */
export const liveAskToken = (token: string) => sessions.has(token)

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v)
const isEmpty = (v: unknown) => (Array.isArray(v) ? !v.length : isObj(v) && !Object.keys(v).length)

/**
 * 从文件现在的内容里撤掉这一轮加进去的部分（original 是第一次写之前的内容）：
 * 只动自己加的键和数组项，用户在执行期间改的别的内容、同时在跑的另几轮加的那一项都留着。
 * 单个值只在还是自己写的那个时才改回原值：同时在跑的另一轮可能已经改成了它要的值
 */
export function unmerge(now: any, added: any, original: any): any {
  if (Array.isArray(now) && Array.isArray(added)) {
    const keep = new Set(Array.isArray(original) ? original : [])
    return now.filter((x) => !added.includes(x) || keep.has(x))
  }
  if (!isObj(now) || !isObj(added)) return now
  const out = { ...now }
  for (const [k, v] of Object.entries(added)) {
    if (!(k in out)) continue
    const o = isObj(original) ? original[k] : undefined
    const nested = (isObj(v) && isObj(out[k])) || (Array.isArray(v) && Array.isArray(out[k]))
    if (nested) {
      const r = unmerge(out[k], v, o)
      if (o === undefined && isEmpty(r)) delete out[k]
      else out[k] = r
    } else if (JSON.stringify(out[k]) !== JSON.stringify(v)) continue
    else if (o === undefined) delete out[k]
    else out[k] = o
  }
  return out
}

/**
 * 把配置合并进工作目录里的文件（没有就新建；绝对路径原样用），返回还原的方法。
 * 还原只撤掉这一轮自己加的那几项，不把整个文件写回执行前的样子：同时在跑的另几轮的条目不受影响，
 * 执行期间用户（或别的程序）在同一个文件里改的内容也不会被冲掉。文件是这一轮新建的、撤完只剩空壳就删掉。
 * 写到一半失败时把已经写的还原再抛出：调用方据此不加引用这些文件的参数（例如 Pi 的 -e 指向不存在的文件会直接起不来）
 */
export async function applyConfigFiles(cwd: string, files: { path: string; content: unknown }[]) {
  const done: { to: string; content: unknown; original: string | null }[] = []
  const restore = async () => {
    for (const d of done.splice(0)) {
      const h = held.get(d.to)
      const last = !h || --h.count <= 0
      if (last) held.delete(d.to)
      // 字符串是整个文件的内容（Pi 的桥接扩展）：最后一轮结束时删掉或写回原文
      if (typeof d.content === 'string') {
        if (!last) continue
        if (d.original === null) await rm(d.to, { force: true })
        else await writeFile(d.to, d.original)
        continue
      }
      await lockedFile(d.to, async () => {
        if (!existsSync(d.to)) return
        const now = parseJson(await readFile(d.to, 'utf8').catch(() => ''))
        // 用户把文件改成读不懂的样子了：不动它
        if (now === undefined) return
        const before = d.original === null ? undefined : parseJson(d.original)
        const out = unmerge(now, d.content, before)
        if (d.original === null && isEmpty(out)) await rm(d.to, { force: true })
        // 撤完和执行前一样：原文写回去，用户的格式（缩进、换行）不变
        else if (d.original !== null && JSON.stringify(out) === JSON.stringify(before))
          await writeFile(d.to, d.original)
        else await writeFile(d.to, JSON.stringify(out, null, 2))
      })
    }
  }
  try {
    await writeAll(cwd, files, done)
  } catch (e) {
    await restore().catch(() => {})
    throw e
  }
  return restore
}

async function writeAll(
  cwd: string,
  files: { path: string; content: unknown }[],
  done: { to: string; content: unknown; original: string | null }[],
) {
  for (const f of files) {
    const to = path.resolve(cwd, f.path)
    const cur = held.get(to)
    if (cur) cur.count++
    else {
      held.set(to, { count: 1, original: existsSync(to) ? await readFile(to, 'utf8') : null })
    }
    const original = held.get(to)!.original
    // 读不懂的原配置不动它，这一轮没有面板工具
    if (typeof f.content !== 'string' && original && parseJson(original) === undefined) {
      done.push({ to, content: {}, original })
      continue
    }
    done.push({ to, content: f.content, original })
    // 字符串是整个文件的内容（例如 Pi 的扩展脚本），直接写，不合并
    if (typeof f.content === 'string') {
      await mkdir(path.dirname(to), { recursive: true })
      await writeFile(to, f.content)
      continue
    }
    // 合并进文件现在的内容：同一个目录里同时在跑的几轮各用一个名字，谁都不会把别人的那一项冲掉
    await lockedFile(to, async () => {
      const now = existsSync(to) ? parseJson(await readFile(to, 'utf8').catch(() => '')) : undefined
      await mkdir(path.dirname(to), { recursive: true })
      await writeFile(to, JSON.stringify(merge(now ?? parseJson(original ?? '') ?? {}, f.content), null, 2))
    })
  }
}
