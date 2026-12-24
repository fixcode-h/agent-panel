import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

const root = mkdtempSync(path.join(tmpdir(), 'agent-panel-0028-'))
process.env.AGENT_PANEL_DATA = path.join(root, 'default')
const { globalTiers } = await import('./0028-global-tiers.ts')
test.after(() => rmSync(root, { recursive: true, force: true }))

const API = {
  id: 'ds',
  name: 'DeepSeek',
  apiKey: 'your-api-key',
  protocol: 'openai-chat',
  models: ['deepseek-v4-pro', 'deepseek-flash'],
  extra: 1,
}
const tier = (model: string) => ({ model, effort: '', context: 0, maxOutput: 0 })
/** 旧版本的设置：默认用 Pi 走 DeepSeek，带着这一版不认识的字段 */
const viaApi = {
  someday: { keep: 1 },
  defaultCli: 'commandcode',
  apis: [API],
  clis: {
    commandcode: {
      authMode: 'api',
      apiId: 'ds',
      tiers: { high: tier('deepseek-v4-pro'), medium: tier('deepseek-v4-pro'), low: tier('deepseek-flash') },
    },
  },
}
let n = 0
function setup(settings: unknown, tasks: Record<string, object> = {}, agents: object[] = []) {
  const dir = path.join(root, `d${n++}`)
  const file = (f: string) => path.join(dir, f)
  const put = (f: string, x: unknown) => {
    mkdirSync(path.dirname(file(f)), { recursive: true })
    writeFileSync(file(f), typeof x === 'string' ? x : JSON.stringify(x))
  }
  put('settings.json', settings)
  put('config/agents.json', agents)
  for (const [id, t] of Object.entries(tasks)) put(`tasks/chats/${id}.json`, { id, mode: 'chat', agentId: '', ...t })
  const read = (f: string) => JSON.parse(readFileSync(file(f), 'utf8'))
  return {
    put,
    settings: () => read('settings.json'),
    clis: () => Object.fromEntries(Object.keys(tasks).map((id) => [id, read(`tasks/chats/${id}.json`).cli ?? ''])),
    stat: () => statSync(file('settings.json')).mtimeMs,
    run: () =>
      globalTiers.run({
        dataDir: dir,
        backup: async () => {},
        moveToBackup: async () => {},
        log: () => {},
      }) as Promise<void>,
  }
}

test('默认 CLI 走 API 的：三档搬成全局的、供应商上点名原来的 CLI，别的字段原样；再跑一遍什么都不动', async () => {
  const m = setup(viaApi)
  await m.run()
  const s = m.settings()
  assert.deepEqual(
    [s.tiers.high.model, s.tiers.medium.model, s.tiers.low.model],
    ['ds::deepseek-v4-pro', 'ds::deepseek-v4-pro', 'ds::deepseek-flash'],
  )
  // 按协议自动配到的是 Pi，不点名的话升级后就换了 CLI
  assert.deepEqual(s.apis, [{ ...API, cli: 'commandcode' }])
  assert.deepEqual([s.someday, s.clis], [viaApi.someday, viaApi.clis])
  const at = m.stat()
  await m.run()
  assert.equal(m.stat(), at)
})

test('用账号登录的、已经配过三档的、设置坏了读不懂的：一个字都不改，也不抛错（抛错后面的迁移永远跑不到）', async () => {
  for (const s of [
    { ...viaApi, clis: {} },
    { ...viaApi, tiers: { high: { model: 'ds::deepseek-flash' } } },
    { ...viaApi, apis: '坏了' },
  ]) {
    const m = setup(s)
    await m.run()
    assert.deepEqual(m.settings(), s)
  }
})

test('会话开在别的 CLI 里的老对话留在原来的 CLI 上；写到一半断电，重跑补齐', async () => {
  const claude = { sessionCli: 'claude', sessions: { '': 's' } }
  const agents = [{ id: 'fixed', cli: 'codex', model: '', effort: '' }]
  const m = setup(
    viaApi,
    {
      other: claude,
      same: { sessionCli: 'commandcode' },
      fresh: {},
      picked: { ...claude, cli: 'pi' },
      flow: { ...claude, mode: 'workflow' },
      // 角色自己点名了 CLI、父对话给子对话定了 CLI：本来就不跟着默认走
      role: { agentId: 'fixed', sessionCli: 'codex' },
      parent: { ...claude, cli: 'claude', childRun: { cli: 'codex', model: '', effort: '' } },
      child: { agentId: 'fixed', parentTaskId: 'parent', sessionCli: 'codex' },
    },
    agents,
  )
  const want = {
    other: 'claude',
    same: '',
    fresh: '',
    picked: 'pi',
    flow: '',
    role: '',
    parent: 'claude',
    child: '',
  }
  await m.run()
  assert.deepEqual(m.clis(), want)
  // 设置最后才写：断在中间时三档还没有，重跑从头再来一遍，已经钉好的不变
  m.put('settings.json', viaApi)
  m.put('tasks/chats/other.json', { id: 'other', mode: 'chat', agentId: '', ...claude })
  await m.run()
  assert.deepEqual(m.clis(), want)
  assert.ok(m.settings().tiers.high.model)
})
