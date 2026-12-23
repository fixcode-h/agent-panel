import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { CLIS } from '../../shared/clis.ts'
import { Settings } from '../../shared/schema.ts'

// 数据目录在加载 store 时就定死、CLI 的配置按 HOME 找：都指到临时目录再加载被测模块
const root = mkdtempSync(path.join(tmpdir(), 'mcp-secrets-'))
process.on('exit', () => rmSync(root, { recursive: true, force: true }))
process.env.AGENT_PANEL_DATA = root
process.env.HOME = root
process.env.USERPROFILE = root
for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'PI_CODING_AGENT_DIR']) delete process.env[k]
writeFileSync(
  path.join(root, 'settings.json'),
  JSON.stringify(
    Settings.parse({
      language: 'zh',
      clis: Object.fromEntries(CLIS.map((c) => [c.id, { enabled: !!c.mcpStore }])),
    }),
  ),
)
const OWN = 'own-config-for-test-aa11'
const FOUND = 'project-file-for-test-bb22'
writeFileSync(
  path.join(root, '.claude.json'),
  JSON.stringify({
    mcpServers: {
      sentry: { type: 'http', url: 'https://mcp.example/mcp', headers: { Authorization: `Bearer ${OWN}` } },
    },
  }),
)
const { mcpApi } = await import('../mcp-store.ts')
const { projectMcpApi } = await import('../projects/mcp.ts')
const { loadProjectMcp } = await import('./file.ts')

/** 远程 MCP：记下每次请求带的 Authorization */
const seen: (string | undefined)[] = []
const remote = createServer((req, res) => {
  seen.push(req.headers.authorization)
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    const { id, method } = JSON.parse(body || '{}')
    const result = method === 'tools/list' ? { tools: [] } : { protocolVersion: '2025-06-18', capabilities: {} }
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ jsonrpc: '2.0', id, result }))
  })
})
await new Promise<void>((r) => remote.listen(0, '127.0.0.1', r))
// 用例失败时也不拖着进程不退
remote.unref()
const url = `http://127.0.0.1:${(remote.address() as AddressInfo).port}/mcp`

const dir = path.join(root, 'game')
mkdirSync(dir)
writeFileSync(
  path.join(dir, '.mcp.json'),
  JSON.stringify({
    mcpServers: { found: { type: 'http', url, headers: { Authorization: `Bearer ${FOUND}`, 'X-Toolsets': 'repos' } } },
  }),
)
const library = mcpApi()
const project = projectMcpApi({ projectPath: async () => dir, enableMcp: async () => {} })
type Entry = {
  name: string
  env: Record<string, string>
  headers: Record<string, string>
  clis: string[]
  raw?: string
}
type Reply = { status: number; text: string; error?: string; ok?: boolean; servers: Entry[]; detected: Entry[] }
async function ask(where: 'library' | 'project', method: string, p: string, body?: object): Promise<Reply> {
  const r = await (where === 'library' ? library : project).request(
    `${p}${where === 'project' ? '?projectId=p1' : ''}`,
    {
      method,
      headers: { 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
    },
  )
  const text = await r.text()
  return { ...JSON.parse(text), status: r.status, text }
}
const blank = { transport: 'stdio', command: 'npx', args: [], env: {}, url: '', headers: {} }
const stored = async (name: string) => (await loadProjectMcp())[name]?.server

test('MCP 的令牌只给页面末四位：不动就原样留着，改了才换，能清空；引用环境变量的和普通值照常显示', async () => {
  const token = 'github-token-for-test-9f31'
  const env = {
    GITHUB_TOKEN: token,
    FIGMA_API_KEY: '${FIGMA_API_KEY}',
    UPSTREAM_AUTH: 'Bearer ${UPSTREAM}',
    // 默认值可能就是真的密钥，不算引用
    MAPS_KEY: '${MAPS_KEY:-maps-for-test-5d5d}',
    LOG_LEVEL: 'debug',
    DATABASE_URL: `postgres://app:${'login-for-test'}@db.example/app`,
  }
  await ask('library', 'PUT', '/github', { mode: 'create', server: { ...blank, env }, clis: ['claude'] })
  const shown = { ...env, GITHUB_TOKEN: '••••9f31', MAPS_KEY: '••••d5d}', DATABASE_URL: '••••/app' }

  for (const where of ['library', 'project'] as const) {
    const got = await ask(where, 'GET', '/')
    assert.doesNotMatch(got.text, /for-test/, `${where}：完整的值不发给页面`)
    const mine = got.servers.find((s) => s.name === 'github')!
    assert.deepEqual(mine.env, shown, where)
    assert.equal(got.servers.find((s) => s.name === 'sentry')!.headers.Authorization, 'Bearer ••••aa11')

    // 原样交回来（改别的、开关某个 Agent）：文件里还是原文，回的也是遮过的
    const kept = await ask(where, 'PUT', '/github', {
      mode: 'update',
      server: { ...mine, command: where },
      clis: ['claude', 'codex'],
      previous: mine,
    })
    assert.equal(kept.status, 200, kept.error)
    assert.doesNotMatch(kept.text, /for-test/)
    assert.deepEqual(await stored('github'), { ...blank, name: 'github', command: where, env })
  }

  const save = (more: object) =>
    ask('library', 'PUT', '/github', { mode: 'update', server: { ...blank, env: more }, clis: ['claude'] })
  // 改名、换新的、清空、删掉一行
  await save({ GH_TOKEN: '••••9f31', DATABASE_URL: 'sqlite://new', FIGMA_API_KEY: '' })
  assert.deepEqual((await stored('github'))!.env, {
    GH_TOKEN: token,
    DATABASE_URL: 'sqlite://new',
    FIGMA_API_KEY: '',
  })
  // 遮过的串改残了、对不上存着的：报错说清是哪一项，什么都不存
  for (const bad of ['•••9f31', '••••9f31x', 'x••••9f31', '']) {
    const r = await save(bad ? { GH_TOKEN: bad } : { OTHER_KEY: '••••0000' })
    assert.equal(r.status, 400, bad)
    assert.match(r.error!, bad ? /GH_TOKEN/ : /OTHER_KEY/)
    assert.equal((await stored('github'))!.env.GH_TOKEN, token)
  }
})

test('测试连接、导入、移到面板用的都是原来的令牌，不是遮过的', async () => {
  // 项目里识别到的：列表和原文里都只有末四位
  const got = await ask('project', 'GET', '/')
  const hit = got.detected.find((d) => d.name === 'found')!
  assert.deepEqual(
    [hit.headers, JSON.parse(hit.raw!).headers].map((h) => h?.Authorization),
    [undefined, 'Bearer ••••bb22'],
  )
  const server = (hit as unknown as { server: Entry }).server
  // 工具集这类普通的请求头照常显示
  assert.deepEqual(server.headers, { Authorization: 'Bearer ••••bb22', 'X-Toolsets': 'repos' })
  assert.doesNotMatch(got.text, /for-test/)

  // 读列表时自动导入了：库里存的是原文
  assert.equal((await stored('found'))!.headers.Authorization, `Bearer ${FOUND}`)
  const lib = got.servers.find((s) => s.name === 'found')!
  const auth = async (where: 'library' | 'project', body: object) => {
    seen.length = 0
    const r = await ask(where, 'POST', '/test', body)
    return [r.ok, ...new Set(seen)]
  }
  assert.deepEqual(await auth('library', lib), [true, `Bearer ${FOUND}`])
  assert.deepEqual(await auth('project', lib), [true, `Bearer ${FOUND}`])
  // 忘了写 Bearer、只改了前面那个词：密钥还是原来那把
  assert.deepEqual(await auth('library', { ...lib, headers: { Authorization: 'Token ••••bb22' } }), [
    true,
    `Token ${FOUND}`,
  ])

  // 项目里那份和库里的不一样时，排查项目里的要拿项目里的去连
  await ask('library', 'PUT', '/found', {
    mode: 'update',
    server: { ...lib, headers: { Authorization: 'Bearer another-for-test-cc33' } },
    clis: ['claude'],
  })
  assert.deepEqual(await auth('project', { ...server, file: '.mcp.json' }), [true, `Bearer ${FOUND}`])
  const back = await ask('project', 'POST', '/import', { items: [{ file: '.mcp.json', name: 'found' }] })
  assert.doesNotMatch(back.text, /for-test/)
  assert.equal((await stored('found'))!.headers.Authorization, `Bearer ${FOUND}`)

  const moved = await ask('library', 'POST', '/sentry/adopt', {})
  assert.doesNotMatch(moved.text, /for-test/)
  assert.equal((await stored('sentry'))!.headers.Authorization, `Bearer ${OWN}`)
  // 遮过的一次都没写进文件（库、各 Agent 自己的配置）
  assert.doesNotMatch(readFileSync(path.join(root, 'config/mcp-library.json'), 'utf8'), /•/)
  assert.doesNotMatch(readFileSync(path.join(root, '.claude.json'), 'utf8'), /•/)
})
