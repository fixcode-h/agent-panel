import { Hono } from 'hono'
import { randomUUID } from 'node:crypto'
import type { McpCallContext, McpResult, McpTool, PluginConfirm, PluginConfirmResult } from './sdk.ts'
import { PLUGIN_FAULT_LEAD } from '../../shared/tool-failures.ts'
import { log } from '../log.ts'
import { notePluginEffect } from './effects.ts'
import { clipPluginResult, saveToHandoff } from './mcp-clip.ts'
import { withPluginLimit } from './limit.ts'
import { mcpDispatch, mcpText } from './mcp-endpoint/rpc.ts'
import { streamWithKeepalive } from './mcp-endpoint/keepalive.ts'
import { noteMounted } from '../mcp-catalog/last-run.ts'
import { deferredIn } from '../../shared/plugins/deferred-tools.ts'
import type { DeferredPluginServer } from './more-tools.ts'

/**
 * 插件给 Agent 的 MCP 工具（Streamable HTTP，ADR 0059）。和设计工具、原来的 Blender 工具一样：
 * 每轮对话开一个会话，地址里带随机令牌，只在这一轮有效；面板只监听本机，接口自己核对令牌（auth.ts 放行这个前缀）。
 * 插件只给工具定义和执行函数（server/plugins/sdk.ts），协议在这里统一处理。
 */

export type { McpCallContext, McpContent, McpResult, McpTool } from './sdk.ts'

export { mcpText }

/**
 * 这一轮对话交给插件会话的钩子（插件接口 3，见 sdk.ts 的 McpToolEffect）：runner 装上
 * - guardEdit：改文件类工具执行前过工具前守卫，拒绝时返回原因；
 * - changed：改文件类工具成功改了这些文件（本机绝对路径），记成这一轮的改动
 */
export interface PluginRunHooks {
  cwd: string
  guardEdit?: (tool: string, paths: string[], input: Record<string, unknown>) => Promise<string>
  changed?: (files: string[]) => void
  /** 工具报进度（ctx.progress）：写进对话里这次调用那一行（插件框架改进 G2） */
  progress?: (server: string, tool: string, text: string) => void
  /** 交给面板的后台命令跑（ctx.background，插件框架改进 G1）：和 Agent 的 run_background 同一套监管 */
  background?: McpCallContext['background']
  /** 用户在这个对话里亲口说过的话（ctx.userWords，插件接口 17） */
  userWords?: McpCallContext['userWords']
  /** 子对话把只能主对话做的事交上去（ctx.askParent，插件接口 22） */
  askParent?: McpCallContext['askParent']
  /** 验证结果带着测试脚本（verified.scenario，插件接口 22）：交回请主对话代跑的子对话 */
  verifiedScenario?: (v: { scenario: string; passed: boolean; run?: string; name?: string }) => void
}

/**
 * 这一轮的确认卡：比插件看到的 ctx.confirm 多一个这次调用的取消信号。调用被取消（CLI 等不及掐断、这一轮结束）时
 * 卡片跟着收起，不留一张点了也没人收的卡（2026-12-09 用户报：授权卡还挂着，对话却接着跑完收尾了）
 */
export type RunConfirm = (req: PluginConfirm, signal?: AbortSignal) => Promise<PluginConfirmResult>

interface Session {
  pluginId: string
  server: string
  taskId: string
  tools: () => McpTool[] | Promise<McpTool[]>
  confirm?: RunConfirm
  hooks?: PluginRunHooks
  /** 正在跑的调用（JSON-RPC id → 取消用的控制器）：这一轮结束、插件关掉、CLI 发取消时 abort（插件框架改进 A3） */
  running: Map<string, AbortController>
  /** 握手时交给 CLI 的服务级说明（插件接口 8） */
  instructions?: string
  /** 父对话模式（PluginRun.parentMode）：写了 deferFor 的工具按它收进 more_tools，不直接列出 */
  parentMode?: string
}

const sessions = new Map<string, Session>() // 模块状态：会话，跟着进程或连接一起没

/** 会话作废：正在跑的调用都取消，插件按 ctx.signal 停掉自己起的进程 */
function endSession(token: string) {
  const s = sessions.get(token)
  sessions.delete(token)
  for (const c of s?.running.values() ?? []) c.abort(new Error('这一轮已经结束了'))
}

/**
 * 开一个会话：返回给 CLI 的服务名和地址；这一轮结束时 close。
 * more 是给面板服务的 more_tools 用的入口：收起来的工具经它列、查、调，走的就是下面 handle 同一条路
 * （守卫、确认卡、进度、改动记录、结果截短），和 CLI 直接调没有差别
 */
export function openPluginMcp(
  pluginId: string,
  server: string,
  taskId: string,
  tools: () => McpTool[] | Promise<McpTool[]>,
  confirm?: RunConfirm,
  hooks?: PluginRunHooks,
  instructions?: string,
  parentMode?: string,
) {
  const token = randomUUID()
  const s: Session = { pluginId, server, taskId, tools, confirm, hooks, running: new Map(), instructions, parentMode }
  sessions.set(token, s)
  const port = Number(process.env.PORT ?? 8787)
  const more: DeferredPluginServer = {
    server,
    // 限时：插件卡住时只少它收起来的那几个，不能让面板自己的工具清单跟着等
    tools: async () =>
      (await withPluginLimit('tools', tools)).map((tool) => ({ tool, deferred: deferredIn(tool, parentMode) })),
    call: async (name, args, callId) => {
      if (!sessions.has(token)) return mcpText(`插件的服务 ${server} 已经关掉了，这个工具用不了`, true)
      const out = await handle(s, { id: callId, method: 'tools/call', params: { name, arguments: args } })
      return out!.result as McpResult
    },
    cancel: (callId, reason) => s.running.get(callId)?.abort(new Error(reason)),
  }
  return {
    name: server,
    url: `http://127.0.0.1:${port}/api/plugins/mcp/${token}`,
    close: () => endSession(token),
    more,
  }
}

/** 插件关掉时：它开着的会话全部作废（下一次调用回「这一轮已经结束了」） */
export function closePluginMcp(pluginId: string) {
  for (const [token, s] of sessions) if (s.pluginId === pluginId) endSession(token)
}

/** 插件算要改哪些文件时出错不拦调用：按算不出（空数组）交给守卫 */
function safeTargets(tool: McpTool, args: Record<string, unknown>) {
  try {
    return (tool.targets?.(args) ?? []).filter((x) => typeof x === 'string' && x.trim())
  } catch {
    return []
  }
}

/** 调用结束：按声明记下改了什么、验证得怎么样（effects.ts），改了的文件交给 runner 记成这一轮的改动 */
function settle(s: Session, tool: McpTool, r: Pick<McpResult, 'isError' | 'changed' | 'verified'>) {
  if (!tool.effect || tool.effect === 'read' || !s.hooks) return
  const sc = r.verified?.scenario
  if (tool.effect === 'verify' && typeof sc === 'string' && sc.trim())
    s.hooks.verifiedScenario?.({
      scenario: sc.trim(),
      passed: !r.isError && !!r.verified?.passed,
      ...(r.verified?.run && { run: String(r.verified.run) }),
      ...(r.verified?.name && { name: String(r.verified.name) }),
    })
  const files = notePluginEffect(s.taskId, s.hooks.cwd, s.server, tool, r)
  if (files.length) s.hooks.changed?.(files)
}

/**
 * 调插件工具：带上取消信号；声明了 timeoutSec 的到时间按出错返回并取消。
 * 被取消（这一轮结束、CLI 取消）时插件可能还没返回，这里不等它：按出错交回，反正 CLI 那边已经不收了
 */
async function callTool(s: Session, tool: McpTool, args: Record<string, unknown>, callId: string) {
  const ctl = new AbortController()
  s.running.set(callId, ctl)
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const stopped = new Promise<never>((_, reject) => {
      const fail = () => reject(ctl.signal.reason instanceof Error ? ctl.signal.reason : new Error('调用被取消'))
      if (ctl.signal.aborted) fail()
      else ctl.signal.addEventListener('abort', fail, { once: true })
      if (tool.timeoutSec && tool.timeoutSec > 0)
        timer = setTimeout(
          () => ctl.abort(new Error(`工具 ${tool.name} 超过 ${tool.timeoutSec} 秒没有完成，已取消`)),
          tool.timeoutSec * 1000,
        )
    })
    return await Promise.race([
      tool.call(args, {
        taskId: s.taskId,
        callId,
        // 插件定的授权键加上插件 id：不同插件起了同名的键也不会互相放行
        confirm:
          s.confirm &&
          ((req) =>
            s.confirm!(
              { ...req, rule: req.rule?.trim() ? `${s.pluginId}:${req.rule.trim()}` : undefined },
              ctl.signal,
            )),
        signal: ctl.signal,
        ...(s.hooks?.progress && {
          progress: (text: string) => {
            // 取消之后的进度不再写：那一行已经结束了
            if (!ctl.signal.aborted) s.hooks?.progress?.(s.server, tool.name, String(text))
          },
        }),
        ...(s.hooks?.background && { background: s.hooks.background }),
        ...(s.hooks?.userWords && { userWords: s.hooks.userWords }),
        ...(s.hooks?.askParent && { askParent: s.hooks.askParent }),
      }),
      stopped,
    ])
  } finally {
    clearTimeout(timer)
    s.running.delete(callId)
  }
}

/**
 * 插件代码自己出的错（读了不存在的字段、fetch 没接住），不是插件写明原因抛的 Error：带上固定开头，Agent 不会当成自己参数写错，
 * 连着几次时面板也认得出是插件的问题（shared/tool-failures.ts 的 panelFault）。SyntaxError 不算：多半是用户的 JSON 写坏了
 */
const brokenCode = (e: unknown) =>
  !(e instanceof Error) || e instanceof TypeError || e instanceof ReferenceError || e instanceof RangeError

/** 一条 JSON-RPC 请求；通知（没有 id）返回 undefined。协议分发和面板外的入口共用（mcp-endpoint/rpc.ts），这里只管这一轮的会话 */
function handle(s: Session, msg: any) {
  // 清单里不列收进 more_tools 的；直接按名字调它们照样执行（记住了名字的模型、保活的旧进程会这么调），所以只在 tools/list 时筛
  const listing = msg?.method === 'tools/list'
  let mounted = 0
  return mcpDispatch(msg, {
    serverInfo: { name: `agent-panel-${s.server}`, version: '1.0.0' },
    instructions: s.instructions,
    list: async () => {
      const all = await s.tools()
      mounted = all.length
      return listing ? all.filter((x) => !deferredIn(x, s.parentMode)) : all
    },
    // CLI 取消某次调用（MCP 的 notifications/cancelled，用户在 CLI 里打断时会发）：那次调用的 signal 触发
    cancel: (id, reason) => s.running.get(id)?.abort(new Error(reason)),
    call: async (tool, args, callId) => {
      const name = tool.name
      try {
        // 改文件类工具先过工具前守卫（只读身份、Bug 先诊断、独立分支越界、凭据……），和 CLI 自己的改文件工具同一套
        if (tool.effect === 'edit' && s.hooks?.guardEdit) {
          const deny = await s.hooks.guardEdit(`${s.server} · ${name}`, safeTargets(tool, args), args)
          if (deny) return mcpText(deny, true)
        }
        const r = await callTool(s, tool, args, callId)
        settle(s, tool, r)
        const { changed: _c, verified: _v, ...res } = r
        // 结果太长的存文件、只回头尾和路径（mcp-clip.ts）：插件结果进了会话就一直占着上下文
        return await clipPluginResult(res, `plugin-${s.server}-${name}-${Date.now()}`, saveToHandoff(s.taskId))
      } catch (e) {
        // 插件工具出错原样交给 Agent（不悄悄重试），日志里也记一笔方便排查；验证类工具出错按没通过记
        log.warn('plugin', `插件工具出错：${s.pluginId}/${name}`, { error: (e as Error).message })
        settle(s, tool, { isError: true })
        return mcpText(`${brokenCode(e) ? PLUGIN_FAULT_LEAD : ''}${(e as Error)?.message ?? String(e)}`, true)
      }
    },
  }).then((out) => {
    // 设置 →「MCP」的总览里显示上一次真实对话挂上了几个（收进 more_tools 的也算，和面板自己的服务一个算法）
    if (listing) noteMounted(s.taskId, s.server, mounted)
    return out
  })
}

/** 挂在 /api/plugins/mcp 下；keepaliveMs 是等待期间发进度的间隔（测试缩短） */
export function pluginMcpApi(keepaliveMs?: number) {
  return (
    new Hono()
      .post('/:token', async (c) => {
        const s = sessions.get(c.req.param('token'))
        if (!s) return c.json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: '这一轮已经结束了' } }, 404)
        const body = await c.req.json().catch(() => null)
        const msgs = Array.isArray(body) ? body : [body]
        // 工具调用一律用事件流回、等待期间发进度：插件工具会弹授权卡等用户点，Claude Code 对「300 秒没有回应也没有进度」的
        // MCP 调用直接掐断，卡片还挂着、Agent 却拿到超时接着往下做（2026-12-09 用户报）。CLI 断开时这次调用取消，卡片跟着收起
        if (msgs.some((m) => m?.method === 'tools/call'))
          return streamWithKeepalive(
            c,
            msgs,
            (signal) => {
              signal.addEventListener(
                'abort',
                () => {
                  for (const m of msgs) s.running.get(String(m?.id))?.abort(new Error('CLI 断开了这次调用'))
                },
                { once: true },
              )
              return Promise.all(msgs.map((m) => handle(s, m)))
            },
            keepaliveMs,
          )
        const out = Array.isArray(body)
          ? (await Promise.all(body.map((m) => handle(s, m)))).filter(Boolean)
          : await handle(s, body)
        if (!out || (Array.isArray(out) && !out.length)) return c.body(null, 202)
        return c.json(out)
      })
      // 不推送服务端消息：GET 打开事件流的请求按协议回 405
      .get('/:token', (c) => c.body(null, 405))
      .delete('/:token', (c) => c.body(null, 200))
  )
}
