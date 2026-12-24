/**
 * 转接程序 mount/bridge.mjs 的入口（ADR 0114）：Claude Code、Codex 把它当 stdio MCP 服务拉起来
 * （node <数据目录>/mount/bridge.mjs --agent <cli>），它把工具调用转给面板的 /api/external/mcp。
 * 转发、重发、断线怎么算在 server/plugins/mcp-endpoint/stdio.ts，这里是面板这一头特有的：
 * 面板在哪（./panel.ts）、没开时列什么（./tools-cache.ts）、会话号从哪取、没做成时怎么跟 Agent 说。
 *
 * 用户开着的会话里跑的可能是几天前的这个程序（Codex 的后台进程会一直留着）：和面板之间的约定只加不改，见 shared/external/files.ts
 */
import { randomUUID } from 'node:crypto'
import { watch } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { MOUNT_FILES, isRestarting, type KeyFile } from '../../../shared/external/files.ts'
import {
  bearerOf,
  CWD_HEADER,
  EXTERNAL_PATHS,
  ROOT_META,
  SESSION_HEADER,
  SPENT_HEADER,
} from '../../../shared/external/protocol.ts'
import { PANEL_RUN_ENV } from '../../../shared/mcp-library/plugin-entry.ts'
import type { RpcMessage } from '../../plugins/mcp-endpoint/rpc.ts'
import { runStdioBridge, type RpcReply } from '../../plugins/mcp-endpoint/stdio.ts'
import { findPanel, readEntry, readKey } from './panel.ts'
import { toolsCache } from './tools-cache.ts'

const DIR = path.dirname(fileURLToPath(import.meta.url))
const CLI = process.argv[process.argv.indexOf('--agent') + 1] ?? ''

/** 面板在重启时，一次调用最多等它多久 */
const RESTART_WAIT_MS = 40_000
/** 握手时等面板给说明：等久了两家的启动会被拖慢 */
const INSTRUCTIONS_MS = 1500
/** 拉清单等多久就先拿上次的顶上。没有上次的多等一会儿，但要赶在 Codex 的启动限时（10 秒）之前 */
const LIST_MS = { cached: 4000, first: 7000, give: 25_000 }
/** 面板的事件流 15 秒一次心跳，四次没来就是断了 */
const SILENT_MS = 60_000

const DOWN = {
  off: 'Agent 面板没开：请用户打开 Agent 面板后再调一次（同一个会话里就能接着用）。',
  newer: 'Agent 面板更新过了，这个会话里的转接程序太旧：请用户新开一个会话再用。',
  unmounted:
    '面板里已经卸下了这个 Agent 的挂载，工具用不了。用户还要用的话，到 Agent 面板「设置 → Agent → 挂载到 Agent」重新挂载。',
}
const LOST =
  '和面板的连接断了，这次做没做完不确定：先 panel_job action=list 看有没有它的编号或结果，没有就先看现状再决定要不要重来。'
const IN_PANEL = '这是面板启动的会话：面板的工具已经直接给了，这里不重复给。'

const text = (s: string): RpcReply => ({ result: { content: [{ type: 'text', text: s }], isError: true } })

/** 没有人回答的算 undefined：到点先走，原来那个接着跑 */
const within = <T>(p: Promise<T>, ms: number): Promise<T | undefined> =>
  Promise.race([p, new Promise<undefined>((r) => setTimeout(r, ms, undefined))])

/** 工具以外的方法都在这里答：面板那头没有资源和提示词，没开时也不能让 CLI 干等 */
function plain(msg: RpcMessage): RpcReply {
  if (msg.method === 'resources/list') return { result: { resources: [] } }
  if (msg.method === 'resources/templates/list') return { result: { resourceTemplates: [] } }
  if (msg.method === 'prompts/list') return { result: { prompts: [] } }
  return { error: { code: -32601, message: `不支持 ${msg.method}` } }
}

const handshake = (msg: RpcMessage, instructions: string): RpcReply => ({
  result: {
    protocolVersion: msg.params?.protocolVersion ?? '2025-03-26',
    capabilities: { tools: { listChanged: true } },
    serverInfo: { name: 'agent-panel', version: '1' },
    ...(instructions && { instructions }),
  },
})

/** 面板启动的 CLI 也会读到这个条目：不给工具，免得同一套出现两份 */
function runInPanel() {
  // 用户在面板里的 Agent 又从命令行开了 Codex 时，它的后台进程带着这个标记，之后从外面开的会话也会走到这里
  process.stderr.write(`${IN_PANEL}（环境里有 ${PANEL_RUN_ENV}）\n`)
  return runStdioBridge({
    target: async () => ({ down: IN_PANEL }),
    answer: async (msg) => {
      if (msg.method === 'initialize') return handshake(msg, IN_PANEL)
      if (msg.method === 'tools/list') return { result: { tools: [] } }
      return msg.method === 'tools/call' ? text(IN_PANEL) : plain(msg)
    },
    whenDown: () => text(IN_PANEL),
  })
}

function runOutside() {
  const ownSession = randomUUID()
  const cache = toolsCache(DIR, CLI)
  /** 最近一次用的凭据文件：会话号、目录从哪取写在里面 */
  let key: KeyFile | undefined
  let instructions = ''
  /** 上次给 CLI 的清单；没列过是 undefined */
  let listed: string | undefined
  /** 上次按哪份 entry.json 拉的清单 */
  let seen = ''
  let wake = new Set<() => void>()

  const cwd = () => {
    const env = key?.outside.cwdEnv
    return (env && process.env[env]) || process.cwd()
  }

  /** 会话号：先看这次调用里带的（Codex 几个会话共用一个进程），再看环境变量，都没有就用这个进程自己的 */
  function sessionOf(msg: RpcMessage): string {
    const { sessionMeta, sessionEnv } = key?.outside ?? {}
    let x: any = sessionMeta && msg.params?._meta
    // 中间某一层可能是一段 JSON 文字
    for (const k of sessionMeta ?? []) x = (typeof x === 'string' ? safeJson(x) : x)?.[k]
    const found = (typeof x === 'string' && x) || (sessionEnv && process.env[sessionEnv]) || ownSession
    return found.replace(/[^\x21-\x7e]/g, '') // 请求头里只能放这些
  }

  const nudge = (ms: number) =>
    new Promise<void>((resolve) => {
      const go = () => {
        clearTimeout(timer)
        wake.delete(go)
        resolve()
      }
      const timer = setTimeout(go, ms)
      wake.add(go)
    })

  const bridge = runStdioBridge({
    silentMs: SILENT_MS,
    busyMs: RESTART_WAIT_MS,
    async target({ msg, waitedMs }) {
      // 只有工具调用值得等面板回来；列清单、握手有上次的可以顶
      const waitMs = msg?.method === 'tools/call' ? Math.max(0, RESTART_WAIT_MS - waitedMs) : 0
      const p = await findPanel({ dir: DIR, cli: CLI, waitMs, nudge })
      if ('down' in p) return { down: DOWN[p.down] }
      key = p.key
      onEntry() // 有的盘上 fs.watch 不灵（网络盘），顺手看一眼
      return {
        url: `http://127.0.0.1:${p.entry.port}${EXTERNAL_PATHS.mcp}`,
        headers: { authorization: bearerOf(p.key), [CWD_HEADER]: encodeURIComponent(cwd()) },
      }
    },
    perCall: (msg, waitedMs): Record<string, string> =>
      msg.method === 'tools/call' ? { [SESSION_HEADER]: sessionOf(msg), [SPENT_HEADER]: String(waitedMs) } : {},
    async answer(msg) {
      if (msg.method === 'initialize') {
        const r = await within(bridge.connect(), INSTRUCTIONS_MS)
        if (r && 'result' in r) instructions = String((r.result as any)?.instructions ?? '')
        return handshake(msg, instructions || (cache.load(cwd())?.instructions ?? ''))
      }
      if (msg.method === 'tools/list') return { result: { tools: await listTools() } }
      return msg.method === 'tools/call' ? undefined : plain(msg)
    },
    whenDown: (_msg, why) => text(why),
    whenLost: () => text(LOST),
  })

  /** 从面板拉一份清单，存成缓存；面板没开是 undefined */
  async function pull(): Promise<unknown[] | undefined> {
    const entry = readEntry(DIR)
    seen = markOf(entry)
    const hello = await bridge.connect()
    if (!('result' in hello)) return undefined
    instructions = String((hello.result as any)?.instructions ?? '')
    const r = await bridge.request('tools/list', {}, LIST_MS.give)
    if (!('result' in r)) return undefined
    const { tools, _meta } = (r.result ?? {}) as { tools?: unknown[]; _meta?: Record<string, unknown> }
    if (!Array.isArray(tools)) return undefined
    const version = entry && entry !== 'newer' ? entry.version : ''
    cache.save({ root: String(_meta?.[ROOT_META] ?? ''), version, instructions, tools })
    return tools
  }

  async function listTools(): Promise<unknown[]> {
    const p = pull()
    const old = cache.load(cwd())?.tools
    const live = await within(p, old ? LIST_MS.cached : LIST_MS.first)
    const tools = live ?? old ?? []
    listed = JSON.stringify(tools)
    if (!live) void p.then(changed) // 拉得慢：到了再看要不要叫 CLI 重新拉
    return tools
  }

  /** 和给过 CLI 的不一样就叫它重新拉。Codex 不理会这条，它要新开会话才看得到 */
  function changed(tools: unknown[] | undefined) {
    if (!tools || listed === undefined || JSON.stringify(tools) === listed) return
    listed = JSON.stringify(tools)
    bridge.notify('notifications/tools/list_changed')
  }

  /** entry.json 变了：面板开了、重启好了，或者勾选、插件、项目变了 */
  function onEntry() {
    const entry = readEntry(DIR)
    if (!entry || entry === 'newer' || isRestarting(entry) || markOf(entry) === seen || listed === undefined) return
    seen = markOf(entry)
    void pull().then(changed)
  }

  function watchEntry() {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const w = watch(DIR, { persistent: false }, (_what, name) => {
        if (name && name !== MOUNT_FILES.entry) return
        const waiting = wake
        wake = new Set()
        for (const go of waiting) go()
        clearTimeout(timer)
        timer = setTimeout(onEntry, 200) // 改名换文件会连着来几下
      })
      w.on('error', () => w.close()) // 挂载目录被删了：全部卸下，没有要看的了
    } catch {
      // 看不了（系统的监视数用完了）：调用时会顺手看，见 target
    }
  }

  // 凭据里写着目录从哪取，第一次找缓存就要用
  const first = readKey(DIR, CLI)
  if (first && first !== 'newer') key = first
  watchEntry()
  return bridge
}

const markOf = (e: ReturnType<typeof readEntry>) => (e && e !== 'newer' ? `${e.pid} ${e.startedAt} ${e.rev}` : '')

function safeJson(s: string): any {
  try {
    return JSON.parse(s)
  } catch {
    return undefined // 不是 JSON：这个字段换了写法，按没有会话号处理
  }
}

if (!/^[\w-]+$/.test(CLI)) {
  process.stderr.write(
    '用法：node bridge.mjs --agent <claude|codex>。这个程序由 Agent 面板写进 CLI 的 MCP 配置，不用手动运行\n',
  )
  process.exit(1)
}
// 一次意外的错误不该让整条 MCP 掉线：Codex 里掉了要新开会话才回得来
process.on('uncaughtException', (e) => process.stderr.write(`转接程序出错：${e.stack ?? e.message}\n`))
const bridge = process.env[PANEL_RUN_ENV] ? runInPanel() : runOutside()
for (const s of ['SIGINT', 'SIGTERM'] as const) process.on(s, bridge.close)
void bridge.done.then(() => process.exit(0))
