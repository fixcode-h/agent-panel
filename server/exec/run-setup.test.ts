/**
 * 开跑前定下「走谁家的哪个模型、用哪个 CLI」：跑不了的说清原因，跑得了的整轮只用那一家的设置。
 * 运行：node scripts/unit-tests.mjs --files=server/exec/run-setup.test.ts
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { AgentCall } from '../../shared/engine/host.ts'
import { Settings, type CliStatus } from '../../shared/schema.ts'
import { cliSettings } from '../../shared/settings.ts'
import type { RealContext } from './real-context.ts'

const dir = mkdtempSync(path.join(tmpdir(), 'agent-panel-run-setup-'))
process.env.AGENT_PANEL_DATA = path.join(dir, 'data')
test.after(() => rmSync(dir, { recursive: true, force: true }))
const { resolveTarget } = await import('./run-setup.ts')
const { callApi } = await import('./api-gate.ts')
const { childEnv } = await import('./process.ts')
const { getSettings, saveSettings } = await import('../settings.ts')
const { resetCaches } = await import('../store.ts')
const { lastRunAt, liveRunsVia, runSeat } = await import('./run-key.ts')

const DS = {
  id: 'ds',
  name: 'DeepSeek',
  apiKey: 'your-api-key-ds',
  protocol: 'openai-chat',
  endpoints: { 'openai-chat': '', anthropic: '' },
  models: ['deepseek-v4-pro', 'deepseek-flash'],
}
/** Claude Code 自己绑着的那家：这一轮点名了别家时，它的地址和密钥不能混进来 */
const RELAY = {
  id: 'relay',
  name: '中转',
  apiKey: 'your-api-key-relay',
  protocol: 'anthropic',
  baseUrl: 'https://relay.example.com',
  models: ['m-1'],
}
const XAI = { id: 'xa', name: 'xAI Grok', apiKey: 'your-api-key-xa', protocol: 'openai-chat', models: ['grok-5'] }
const TIERS = {
  high: { model: 'ds::deepseek-v4-pro' },
  medium: { model: 'relay::m-1' },
  low: { model: 'xa::grok-5' },
  defaultModel: '@high',
}
const make = (x: object = {}) =>
  Settings.parse({ apis: [DS, RELAY, XAI], clis: { claude: { authMode: 'api', apiId: 'relay' } }, ...x })
// 文案按存着的设置的语言出
await saveSettings(make({ language: 'zh' }))
const installed = (...ids: string[]) =>
  ['claude', 'codex', 'pi'].map((id) => ({ id, enabled: true, installed: ids.includes(id) })) as CliStatus[]

function setup(o: { settings?: Settings; model?: string; swaps?: object[]; clis?: CliStatus[]; tier?: string } = {}) {
  const role = { id: 'r1', name: '角色', cli: '', model: '', effort: '', extraArgs: ['--chrome'], enabled: true }
  const ctx = {
    task: {
      id: 't1',
      mode: o.tier === undefined ? 'chat' : 'workflow',
      agentId: 'r1',
      cli: '',
      model: o.model ?? '',
      effort: '',
      quotaResume: o.swaps && { swaps: o.swaps },
    },
    agents: [role],
    settings: o.settings ?? make(),
    project: { path: dir },
    clis: o.clis ?? installed('claude', 'codex', 'pi'),
  } as unknown as RealContext
  const step = o.tier === undefined ? {} : { tier: o.tier, step: { id: 's1' } }
  return { ctx, call: { agentId: 'r1', sessionKey: 'r1', prompt: 'x', ...step } as unknown as AgentCall }
}
async function target(o: Parameters<typeof setup>[0]) {
  const { ctx, call } = setup(o)
  const r = await resolveTarget(ctx, call)
  assert.ok(!('error' in r), 'error' in r ? r.error : '')
  // 排并发名额和真的去请求的必须是同一家，不然占着 A 家的名额请求 B 家
  assert.equal(callApi(ctx, call)?.id, r.run.api || undefined)
  return r
}
async function refused(o: Parameters<typeof setup>[0]) {
  const { ctx, call } = setup(o)
  const r = await resolveTarget(ctx, call)
  assert.ok('error' in r, '应该跑不了')
  return r.error!
}
const env = (cs: { env: { key: string; value: string }[] }) => Object.fromEntries(cs.env.map((e) => [e.key, e.value]))

test('点名了供应商：模型、地址、密钥都是那一家的，CLI 自己绑的那家一点不混进来', async () => {
  const r = await target({ model: 'ds::deepseek-flash' })
  assert.deepEqual([r.cliId, r.model, r.run.api], ['claude', 'deepseek-flash', 'ds'])
  // runner.ts 把 turn 交给 invokeCli，那边再从里面取一遍地址和密钥：两份要一样
  for (const cs of [r.cs, cliSettings(r.turn, r.cliId)]) {
    assert.match(env(cs).ANTHROPIC_BASE_URL, /deepseek\.com\/anthropic/)
    assert.ok(Object.values(env(cs)).includes('your-api-key-ds'))
    assert.doesNotMatch(JSON.stringify(cs), /relay/)
  }
  // 没点名的照旧走 CLI 自己绑的那家
  const own = await target({})
  assert.deepEqual([own.cliId, own.run.api, own.model], ['claude', 'relay', 'm-1'])
})

test('CLI 环境变量、系统环境变量里填着中转的令牌：选了别家不带过去；用账号跑、CLI 自己绑着那一家时照旧', async (t) => {
  t.after(() => {
    delete process.env.ANTHROPIC_AUTH_TOKEN
    delete process.env.CLAUDE_CODE_USE_BEDROCK
  })
  process.env.ANTHROPIC_AUTH_TOKEN = 'your-api-key-system'
  // 开着它时 Claude Code 不看接口地址，直接发到 Bedrock
  process.env.CLAUDE_CODE_USE_BEDROCK = '1'
  const mine = [
    { key: 'ANTHROPIC_BASE_URL', value: 'https://mine.example.com' },
    { key: 'ANTHROPIC_AUTH_TOKEN', value: 'your-api-key-mine' },
    { key: 'ANTHROPIC_CUSTOM_HEADERS', value: 'x-api-key: your-api-key-mine' },
    { key: 'FOO', value: '1' },
  ]
  const envOf = async (o: Parameters<typeof setup>[0]) => {
    const e = childEnv((await target(o)).cs.env)
    const keys = [e.ANTHROPIC_API_KEY, e.ANTHROPIC_AUTH_TOKEN, e.ANTHROPIC_CUSTOM_HEADERS, e.CLAUDE_CODE_USE_BEDROCK]
    return [e.ANTHROPIC_BASE_URL, ...keys.map((x) => x || ''), e.FOO]
  }
  const account = make({ clis: { claude: { env: mine } } })
  assert.deepEqual(await envOf({ settings: account, model: 'ds::deepseek-flash' }), [
    'https://api.deepseek.com/anthropic',
    'your-api-key-ds',
    '',
    '',
    '',
    '1',
  ])
  assert.deepEqual((await envOf({ settings: account })).slice(0, 5), [
    'https://mine.example.com',
    '',
    'your-api-key-mine',
    'x-api-key: your-api-key-mine',
    '1',
  ])
  // 密钥一直写在环境变量里、供应商上没填的老配置：绑着的就是这一家，照旧能跑
  const bound = make({
    apis: [{ ...RELAY, apiKey: '' }],
    clis: { claude: { authMode: 'api', apiId: 'relay', env: mine } },
  })
  assert.deepEqual((await envOf({ settings: bound, model: 'relay::m-1' })).slice(1, 3), ['', 'your-api-key-mine'])
})

test('没填密钥、没填地址的不启动：CLI 会拿登录着的账号令牌、或者这家的密钥发到别处；本机的接口不用密钥', async () => {
  const bare = { ...RELAY, apiKey: '' }
  assert.match(await refused({ settings: make({ apis: [bare], clis: {} }), model: 'relay::m-1' }), /中转 还没填密钥/)
  // 换电脑导入设置以后就是这样：CLI 还绑着它，密钥没跟过来
  assert.match(await refused({ settings: make({ apis: [bare] }) }), /中转 还没填密钥/)
  const nowhere = make({ apis: [{ ...RELAY, baseUrl: '' }], clis: {} })
  assert.match(await refused({ settings: nowhere, model: 'relay::m-1' }), /中转 还没填接口地址/)
  const ollama = {
    id: 'ol',
    name: 'Ollama',
    baseUrl: 'http://localhost:11434/v1',
    protocol: 'openai-chat',
    models: ['q'],
  }
  const local = await target({ settings: make({ apis: [ollama] }), model: 'ol::q' })
  assert.equal(local.cliId, 'pi')
  assert.ok(env(local.cs).AGENT_PANEL_API_KEY, 'Pi 的配置里密钥写的是引用这个变量，空着它不发请求就报没有密钥')
})

test('工作流节点跟全局三档：三档分属三家，各用各的 CLI、地址和密钥；角色给别的 CLI 写的参数不带', async () => {
  const settings = make({ tiers: TIERS })
  const seen = []
  for (const tier of ['high', 'medium', 'low']) {
    const r = await target({ settings, tier })
    seen.push([r.cliId, r.run.api, r.cs.api?.apiKey, r.agent.extraArgs.length])
  }
  assert.deepEqual(seen, [
    ['claude', 'ds', 'your-api-key-ds', 1],
    ['claude', 'relay', 'your-api-key-relay', 1],
    ['pi', 'xa', 'your-api-key-xa', 0],
  ])
})

test('跑不了的说清原因：供应商删了、密钥解不开、CLI 停用、CLI 没装；用账号的没装不在这里拦（检测可能误报）', async () => {
  assert.match(await refused({ model: 'gone::m' }), /供应商/)
  assert.match(
    await refused({ settings: make({ clis: { claude: { enabled: false } } }), model: 'ds::deepseek-flash' }),
    /停用/,
  )
  // 命令写成一个肯定找不到的：检测说没装时还会按命令再找一次
  const none = make({ clis: { claude: { command: '/no/such/claude' } } })
  const why = await refused({ settings: none, model: 'ds::deepseek-flash', clis: installed('codex') })
  assert.match(why, /DeepSeek/)
  assert.match(why, /Claude Code/)
  const acct = await target({ settings: none, clis: installed('codex') })
  assert.deepEqual([acct.cliId, acct.run.api], ['claude', ''])
  // 加密用的 key 坏了：不带着空密钥启动（CLI 只会报一个看不懂的 401）；放回来就好
  const key = path.join(dir, 'data', 'secrets', 'key')
  const good = readFileSync(key)
  const reread = (body: Buffer | string) => (writeFileSync(key, body), resetCaches(), getSettings())
  assert.match(await refused({ settings: await reread('x'), model: 'ds::deepseek-flash' }), /DeepSeek 的密钥解不开/)
  await target({ settings: await reread(good), model: 'ds::deepseek-flash' })
})

test('换到备用供应商：按备用那家跑；备用的后来被删了就报出来，说能换回去，不悄悄退回原来那家', async () => {
  const swap = (to: string) => [
    { from: 'ds::deepseek-flash', to: { cli: '', model: to }, at: new Date().toISOString() },
  ]
  const r = await target({ model: 'ds::deepseek-flash', swaps: swap('relay::m-1') })
  assert.deepEqual([r.run.api, r.model, r.cs.api?.apiKey], ['relay', 'm-1', 'your-api-key-relay'])
  assert.match(await refused({ model: 'ds::deepseek-flash', swaps: swap('gone::m') }), /供应商.*换回去/s)
})

test('正在跑的登记：自动重跑换了家顶掉前一条，收完注销；最近一次用的谁留着给换备用时看', async () => {
  const seat = runSeat()
  const run = async (model: string) => {
    const { ctx, call } = setup({ model })
    await resolveTarget(ctx, call, seat)
    return liveRunsVia().map((x) => x.key)
  }
  assert.deepEqual(await run('ds::deepseek-flash'), ['ds::deepseek-flash'])
  assert.deepEqual(await run('relay::m-1'), ['relay::m-1'])
  seat.free()
  assert.deepEqual(liveRunsVia(), [])
  assert.equal(lastRunAt('t1')?.key, 'relay::m-1')
})
