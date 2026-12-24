/** /api/external/* 的路由（ADR 0114）：核对来源和凭据，把 MCP 协议接到清单（./catalog.ts）和调用（./call.ts）上 */
import type { HttpBindings } from '@hono/node-server'
import { RESPONSE_ALREADY_SENT } from '@hono/node-server/utils/response'
import { Hono, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { GUARD_EVENTS, type HookPost } from '../../shared/external/hook.ts'
import { EXTERNAL_PATHS, ROOT_META, type HelloReply } from '../../shared/external/protocol.ts'
import { viaProxy } from '../auth.ts'
import { isLocalHost } from '../hosts.ts'
import {
  createMcpHttpEndpoint,
  type EndpointClient,
  type EndpointRequest,
  type McpHttpEndpoint,
} from '../plugins/mcp-endpoint/http.ts'
import { callOutside } from './call.ts'
import { toolsFor } from './catalog.ts'
import { externalDeps } from './deps.ts'
import { entryOpen } from './entry-file.ts'
import { PANEL_TOOLS } from './entry-server.ts'
import { answerExternalHook } from './hook/index.ts'
import { cancelJobsOf } from './jobs.ts'
import { helloProof, onKeyDropped, whoIs } from './keys.ts'
import { projectAt } from './projects.ts'
import { sessionOf, sessionsOf } from './sessions.ts'

/** 这次请求在哪个项目里、能看到哪些工具 */
async function catalogOf(client: EndpointClient, { headers }: EndpointRequest) {
  const session = sessionOf({ cli: client.id, cliName: client.name }, headers)
  const { project } = await projectAt(session.cwd)
  return { project, ...(await toolsFor({ session, project })) }
}

function mcpEndpoint(): McpHttpEndpoint {
  return createMcpHttpEndpoint({
    serverInfo: { name: PANEL_TOOLS, version: externalDeps().version },
    stream: 'always',
    origin: 'none',
    identify: (headers) => {
      const who = whoIs(headers)
      return who
        ? { client: { id: who.cli, name: who.cliName } }
        : { error: '接入凭据不对，或者已经卸下了：请用户在面板「设置 → Agent → 挂载到 Agent」里重新挂载' }
    },
    busy: () => (entryOpen() ? undefined : 'Agent 面板正在启动或退出，稍后再试'),
    instructions: async (client, req) => (await catalogOf(client, req)).instructions,
    // 调用时不建整份清单（要问每个插件，一个最多 8 秒）：给空的，全部走 missing，由 callOutside 只找这一个
    tools: async (client, req) =>
      req.method === 'tools/list' ? (await catalogOf(client, req)).tools.map((x) => x.tool) : [],
    call: (tool, args, ctx) => callOutside(tool.name, args, ctx),
    missing: callOutside,
    listMeta: async (client, req) => {
      const { project } = await catalogOf(client, req)
      return { [ROOT_META]: project?.path.replaceAll('\\', '/') ?? '' }
    },
  })
}

/**
 * 只收本机程序发来的：转接程序不带 Origin，带了就是浏览器；带转发头的是从外网经反向代理进来的。
 * 面板的访问令牌管不到这里（凭据自己认），所以这两样要自己查
 */
const localOnly: MiddlewareHandler = async (c, next) => {
  const from = (name: string) => c.req.header(name)
  if (!isLocalHost(from('host') ?? '') || from('origin') !== undefined || viaProxy(from))
    return c.json({ error: '只接受本机程序的请求' }, 403)
  await next()
}

const HELLO_MAX = 4096
/** 钩子的输入里有整份要写的文件、命令的输出 */
const HOOK_MAX = 16 * 1024 * 1024
const NONCE = /^[\w-]{16,200}$/

export function externalRoutes(): Hono<{ Bindings: HttpBindings }> {
  const ep = mcpEndpoint()
  // 卸下以后：开着的会话断开，还在跑的都停掉
  onKeyDropped((cli) => {
    ep.drop(cli)
    for (const s of sessionsOf(cli)) cancelJobsOf(s.id)
  })
  const app = new Hono<{ Bindings: HttpBindings }>()
  app.use('/api/external/*', localOnly)
  app.post(EXTERNAL_PATHS.hello, bodyLimit({ maxSize: HELLO_MAX }), async (c) => {
    const { id, nonce } = (await c.req.json().catch(() => null)) ?? {}
    const proof = typeof id === 'string' && NONCE.test(String(nonce)) ? helloProof(id, String(nonce)) : undefined
    if (!proof) return c.json({ error: '不认识这份凭据' }, 401)
    return c.json({ proof, version: externalDeps().version } satisfies HelloReply)
  })
  app.all(EXTERNAL_PATHS.mcp, async (c) => {
    await ep.handle(c.env.incoming, c.env.outgoing)
    return RESPONSE_ALREADY_SENT
  })
  app.post(EXTERNAL_PATHS.hook, bodyLimit({ maxSize: HOOK_MAX }), async (c) => {
    const who = whoIs(c.env.incoming.headers)
    if (!who) return c.json({ error: '接入凭据不对，或者已经卸下了' }, 401)
    const body: HookPost | null = await c.req.json().catch(() => null)
    if (!body || !GUARD_EVENTS.includes(body.event)) return c.json({ error: '不认识的钩子请求' }, 400)
    return c.json(await answerExternalHook(who, { ...body, cwd: String(body.cwd ?? '') }))
  })
  app.all('/api/external/*', (c) => c.json({ error: '没有这个地址' }, 404))
  return app
}
