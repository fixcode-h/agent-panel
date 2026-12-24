/**
 * 在测试里当一回「面板外的 Agent」（ADR 0114）：照挂载写进各家配置的那条启动命令拉起 mount/bridge.mjs，
 * 列工具、调工具、回弹窗。命令从真的配置里读，路径或参数写错了测得出来。
 * 会话号、项目目录放在哪照 CLI 定义的 mount.outside，不按 CLI 名字分。插件仓库的 ue/scripts/smoke-external.mjs 也用这一份
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'

const ROOT = path.resolve(import.meta.dirname, '../..')
const SERVER = 'panel-tools'

/** 挂载写进这家配置的 panel-tools 那一条；没有返回 undefined */
export function mountedServer(cli, { dataDir, homeDir }) {
  // 挂的是一个插件目录的，MCP 条目在它的 .mcp.json 里
  const dir = path.join(dataDir, 'mount', cli)
  const file = (existsSync(dir) ? readdirSync(dir) : [])
    .map((d) => path.join(dir, d, '.mcp.json'))
    .find((f) => existsSync(f))
  if (file) return JSON.parse(readFileSync(file, 'utf8')).mcpServers[SERVER]
  const toml = path.join(homeDir, `.${cli}/config.toml`)
  const text = existsSync(toml) ? readFileSync(toml, 'utf8') : ''
  const from = text.indexOf(`[mcp_servers.${SERVER}]`)
  if (from < 0) return undefined
  const value = (key) => JSON.parse(new RegExp(`^${key} = (.+)$`, 'm').exec(text.slice(from))[1])
  return { command: value('command'), args: value('args') }
}

/** 跑测试的多半就是某个 Agent：它的会话号、项目目录不能漏给转接程序 */
const cleanEnv = () =>
  Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|CODEX|AGENT_PANEL|AGENT_PLUGIN)/.test(k)))

/** 人看完再点至少要这么久：比 shared/external/limits.ts 的 ASK_FAST_MS 长 */
const HUMAN_MS = 1200

/**
 * 开一个会话。answer（每次调用可以换）：
 * accept / decline 隔一会儿点；cancel 马上回，是「弹不出来」的样子（claude -p、codex exec）；none 一直不点；
 * auto 马上回同意：Codex 从不询问又开着完全访问时自己回的，窗口没出来过
 */
export async function openOutsideCli(cli, { dataDir, homeDir, cwd, session = randomUUID(), env = {}, onExit }) {
  const server = mountedServer(cli, { dataDir, homeDir })
  if (!server) throw new Error(`${cli} 的配置里没有 ${SERVER}：还没挂载，或者没有勾着的工具`)
  const { outside = {} } = JSON.parse(readFileSync(path.join(ROOT, `shared/clis/${cli}.json`), 'utf8')).mount
  const p = spawn(server.command, server.args, {
    cwd,
    env: {
      ...cleanEnv(),
      HOME: homeDir,
      USERPROFILE: homeDir,
      ...server.env,
      ...(outside.sessionEnv && { [outside.sessionEnv]: session }),
      ...env,
    },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  p.on('error', (e) => console.error('转接程序起不来', e))
  // 被杀掉以后还有没写完的：不接的话 EPIPE 会让整个测试进程退出
  p.stdin.on('error', () => {})
  const stop = () => p.kill('SIGKILL')
  onExit?.(stop)

  /** 每次调用都带的 _meta：会话号跟着调用走的那家（shared/clis 的 sessionMeta 是一层层的键，最外层的值是 JSON 文字） */
  const [outer, ...inner] = outside.sessionMeta ?? []
  const _meta = outer && {
    [outer]: JSON.stringify(inner.reduceRight((v, k) => ({ [k]: v }), session)),
  }

  let answer = 'accept'
  /** 弹过的窗口：{ id, message, closed } */
  const windows = []
  const got = []
  const looks = new Set()
  const send = (m) => p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`)
  const reply = (id, action) => send({ id, result: { action, content: {} } })
  createInterface({ input: p.stdout }).on('line', (l) => {
    const m = JSON.parse(l)
    got.push(m)
    if (m.method === 'elicitation/create') {
      windows.push({ id: m.id, message: m.params.message, closed: false })
      const say = answer
      if (say === 'auto') reply(m.id, 'accept')
      else if (say !== 'none') setTimeout(() => reply(m.id, say), say === 'cancel' ? 0 : HUMAN_MS)
    }
    if (m.method === 'notifications/cancelled')
      for (const w of windows) if (w.id === m.params.requestId) w.closed = true
    for (const look of looks) look()
  })
  /** 等到收过一条符合的消息 */
  const until = (want, what = '消息', ms = 60_000) =>
    new Promise((resolve, reject) => {
      const look = () => {
        const m = got.find(want)
        if (!m) return
        clearTimeout(late)
        looks.delete(look)
        resolve(m)
      }
      const late = setTimeout(() => {
        looks.delete(look)
        reject(new Error(`等了 ${ms / 1000} 秒没等到${what}`))
      }, ms)
      looks.add(look)
      look()
    })

  let n = 0
  /** 发一个请求，不等结果：要中途取消、同时开几个时用 */
  const start = (method, params = {}) => {
    const id = `t${++n}`
    send({ id, method, params })
    return { id, reply: until((m) => m.id === id && !m.method, ` ${method} 的回应`) }
  }
  const ask = async (method, params) => (await start(method, params).reply).result
  const init = await ask('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: { elicitation: {} },
    clientInfo: { name: cli, version: '1' },
  })
  send({ method: 'notifications/initialized' })

  /** 开始调一个工具。done：文字、是不是报错、这次弹了哪些窗口 */
  const begin = (name, args = {}, say = 'accept') => {
    answer = say
    const from = windows.length
    const { id, reply } = start('tools/call', { name, arguments: args, ...(_meta && { _meta }) })
    const done = reply.then(({ result, error }) => ({
      text: result?.content?.map((c) => c.text ?? '').join('\n') ?? JSON.stringify(error),
      isError: !!result?.isError || !!error,
      asked: windows.slice(from).map((w) => w.message),
      result,
    }))
    return { id, done, cancel: () => send({ method: 'notifications/cancelled', params: { requestId: id } }) }
  }
  return {
    pid: p.pid,
    session,
    /** 开头给模型的用法说明 */
    hint: init.instructions,
    init,
    windows,
    got,
    send,
    reply,
    until,
    ask,
    begin,
    call: (name, args, say) => begin(name, args, say).done,
    tools: async () => (await ask('tools/list')).tools,
    names: async () => (await ask('tools/list')).tools.map((x) => x.name),
    close: stop,
  }
}
