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

/** 远程 MCP：记下每次请求带的 Authorization 和请求的地址 */
const seen: (string | undefined)[] = []
const asked: (string | undefined)[] = []
const remote = createServer((req, res) => {
  seen.push(req.headers.authorization)
  asked.push(req.url)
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
  for (const bad of ['•••9f31', '••••9f31x', '••••9f3', 'x••••9f31', '']) {
    const r = await save(bad ? { GH_TOKEN: bad } : { OTHER_KEY: '••••0000' })
    assert.equal(r.status, 400, bad)
    assert.match(r.error!, bad ? /GH_TOKEN/ : /OTHER_KEY/)
    assert.equal((await stored('github'))!.env.GH_TOKEN, token)
  }
})

test('测试连接、导入、收进面板用的都是原来的令牌，不是遮过的', async () => {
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
  // 遮过的一次都没写进文件；它自己配置里那份原样留着，面板外照常用
  assert.doesNotMatch(readFileSync(path.join(root, 'config/mcp-library.json'), 'utf8'), /•/)
  assert.deepEqual(JSON.parse(readFileSync(path.join(root, '.claude.json'), 'utf8')).mcpServers.sentry.headers, {
    Authorization: `Bearer ${OWN}`,
  })
})

test('写在启动参数和地址里的令牌也只给末四位：不动就原样留着，拿去连接的是原文，挪错地方的圆点不存', async () => {
  const LOGIN = 'login-for-test-dd44'
  const args = [
    ...['-y', 'some-mcp', '--api-key', 'flag-for-test-ee55', '--log-level=debug', '--token=inline-for-test-ff66'],
    ...[
      '--header',
      'Authorization: Bearer first-for-test-aa77',
      '--header',
      'Authorization: Bearer again-for-test-bb88',
    ],
    ...['-e', 'GITHUB_PAT=docker-for-test-cc99', `postgresql://app:${LOGIN}@db.example/app`],
    ...['--config', '{"region":"eu","apiKey":"json-for-test-1a2b"}', 'C:\\Users\\me\\project'],
  ]
  const shown = [
    ...['-y', 'some-mcp', '--api-key', '••••ee55', '--log-level=debug', '--token=••••ff66'],
    ...['--header', 'Authorization: Bearer ••••aa77', '--header', 'Authorization: Bearer ••••bb88'],
    ...['-e', 'GITHUB_PAT=••••cc99', `postgresql://app:${'••••dd44'}@db.example/app`],
    ...['--config', '{"region":"eu","apiKey":"••••1a2b"}', 'C:\\Users\\me\\project'],
  ]
  await ask('library', 'PUT', '/args', { mode: 'create', server: { ...blank, args }, clis: ['claude'] })
  const at = `${url}?mode=all&api_key=fake-query-for-test-3c4d`
  await ask('library', 'PUT', '/addr', {
    mode: 'create',
    server: { ...blank, transport: 'http', command: '', url: at },
    clis: ['claude'],
  })
  // 项目文件里也写着：条目、原文、安全扫描的片段都不带完整的
  writeFileSync(
    path.join(dir, '.mcp.json'),
    JSON.stringify({ mcpServers: { inline: { command: 'npx', args }, linked: { type: 'http', url: at } } }),
  )
  for (const where of ['library', 'project'] as const) {
    const got = await ask(where, 'GET', '/')
    assert.doesNotMatch(got.text, /for-test/, where)
    const mine = got.servers.find((s) => s.name === 'args') as unknown as { args: string[] }
    assert.deepEqual(mine.args, shown, where)
    const kept = await ask(where, 'PUT', '/args', {
      mode: 'update',
      server: { ...mine, command: where },
      clis: ['claude'],
    })
    assert.equal(kept.status, 200, kept.error)
    assert.deepEqual((await stored('args'))!.args, args, where)

    const addr = got.servers.find((s) => s.name === 'addr') as unknown as { url: string }
    assert.equal(addr.url, `${url}?mode=all&api_key=••••3c4d`)
    asked.length = 0
    assert.equal((await ask(where, 'POST', '/test', addr)).ok, true)
    assert.deepEqual([...new Set(asked)], ['/mcp?mode=all&api_key=fake-query-for-test-3c4d'], where)
  }
  // 连不上时的原因也会给页面看：带账号密码的地址 fetch 直接拒绝，报错里是整个地址
  const refused = await ask('library', 'POST', '/test', {
    ...{ ...blank, name: 'login', transport: 'http' },
    url: url.replace('://', `://app:${LOGIN}@`),
  })
  assert.equal(refused.ok, false)
  assert.match(refused.error!, /••••dd44@127/)
  assert.doesNotMatch(refused.text, /for-test/)

  // 删掉第一个请求头、中间插一个参数：剩下的还是各自原来那把
  const save = (more: object) =>
    ask('library', 'PUT', '/args', { mode: 'update', server: { ...blank, ...more }, clis: ['claude'] })
  const moved = await save({ args: ['--verbose', ...shown.slice(0, 6), ...shown.slice(8)] })
  assert.equal(moved.status, 200, moved.error)
  assert.deepEqual((await stored('args'))!.args, ['--verbose', ...args.slice(0, 6), ...args.slice(8)])
  // 对不上存着的、改残了的、写进启动命令的：报错，什么都不存
  const before = await stored('args')
  for (const bad of [
    { args: ['--other-key', '••••0000'] },
    { args: ['--api-key', '••••ee55x'] },
    { args: ['--api-key', '••••ee5'] },
    { args: ['说明 ••••'] },
    { command: 'npx ••••ee55x' },
    { transport: 'http', url: 'https://mcp.example/••••0000' },
  ]) {
    const r = await save(bad)
    assert.equal(r.status, 400, JSON.stringify(bad))
    assert.match(r.error!, /重新填一遍/)
    assert.deepEqual(await stored('args'), before)
  }
})
