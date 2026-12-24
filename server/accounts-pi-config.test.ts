import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

// 数据目录和 Pi 的配置目录都换成临时的：prepareAuth 会真的读写 models.json，不能碰本机配置。
// 面板里选的 API 写在面板自己目录的 cli-config/pi/models.json（由扩展登记给 Pi，ADR 0104 四期），不写 Pi 的目录
const dataDir = mkdtempSync(path.join(tmpdir(), 'agent-panel-pi-config-'))
const piDir = mkdtempSync(path.join(tmpdir(), 'agent-panel-pi-agent-'))
process.env.AGENT_PANEL_DATA = dataDir
process.env.PI_CODING_AGENT_DIR = piDir
mkdirSync(dataDir, { recursive: true })
mkdirSync(piDir, { recursive: true })

const { ApiConfig } = await import('../shared/accounts.ts')
const { prepareAuth } = await import('./accounts.ts')
const { getSettings, saveSettings } = await import('./settings.ts')

type Provider = { baseUrl?: string; models?: Array<{ baseUrl?: string }> }
type Providers = Record<string, Provider>
const modelsFile = path.join(dataDir, 'cli-config', 'pi', 'models.json')
mkdirSync(path.dirname(modelsFile), { recursive: true })
const readModels = () => JSON.parse(readFileSync(modelsFile, 'utf8')) as { providers: Providers }
/** Pi 的 schema：baseUrl 只在出现时要求至少 1 个字符，provider 和 models 条目都可以不带 */
const urlsValid = (providers: Providers) =>
  Object.values(providers).every(
    (p) =>
      (p.baseUrl === undefined || (typeof p.baseUrl === 'string' && p.baseUrl.length > 0)) &&
      (p.models ?? []).every((m) => m.baseUrl === undefined || (typeof m.baseUrl === 'string' && m.baseUrl.length > 0)),
  )

/** 把 Pi 切到 API 方式，并选中一个 API */
async function usePiApi(api: Record<string, unknown>) {
  const s = await getSettings()
  await saveSettings({
    ...s,
    apis: [ApiConfig.parse(api)],
    clis: {
      ...s.clis,
      pi: { ...s.clis.pi, enabled: true, authMode: 'api', apiId: String(api.id), apiProtocol: 'openai-chat' },
    },
  })
}

test('写 Pi 配置前只删空的 baseUrl 键，再写入合法 provider', async () => {
  writeFileSync(
    modelsFile,
    JSON.stringify({
      providers: {
        // 内置 provider 的空地址键会让整份文件失效；provider 和 models 要保留
        deepseek: { baseUrl: '', api: 'openai-completions', models: [{ id: 'deepseek-chat' }] },
        // 内置 provider 不带地址本来就合法
        anthropic: { modelOverrides: { 'claude-opus-4-7': { reasoning: true } } },
        mine: { baseUrl: 'https://mine.example.com/v1', api: 'openai-completions', models: [] },
      },
    }),
  )
  await usePiApi({
    id: 'open-design',
    name: 'OpenDesign',
    provider: 'opendesign',
    protocol: 'openai-chat',
    baseUrl: 'https://amr-link.open-design.ai/v1',
    apiKey: 'sk-x',
    models: ['deepseek-v4.1-flash'],
  })
  await prepareAuth('pi')
  const { providers } = readModels()
  // 空键被删掉，provider 和模型都保留；没带地址的 provider 不受影响
  assert.equal(providers.deepseek.baseUrl, undefined)
  assert.deepEqual(providers.deepseek.models, [{ id: 'deepseek-chat' }])
  assert.ok(providers.anthropic)
  assert.ok(providers.mine)
  // 写进去的 provider 带非空地址，整份文件里每个 baseUrl 都合法
  assert.equal(providers.opendesign.baseUrl, 'https://amr-link.open-design.ai/v1')
  assert.ok(urlsValid(providers))
  // Pi 自己的目录一个文件都没多；带这份模型表的扩展放在旁边，启动参数里用 -e 带上
  assert.deepEqual(readdirSync(piDir), [])
  const ext = path.join(path.dirname(modelsFile), 'agent-panel-api.ts')
  assert.match(readFileSync(ext, 'utf8'), /registerProvider/)
  const { cliSettings } = await import('../shared/settings.ts')
  assert.deepEqual(cliSettings(await getSettings(), 'pi').apiArgs, ['-e', ext])
})

test('API 没有接口地址时不写 provider，并清掉面板以前写过的旧地址', async () => {
  writeFileSync(
    modelsFile,
    JSON.stringify({
      providers: {
        relay: { baseUrl: 'https://old.example.com/v1', api: 'openai-completions', models: [{ id: 'old' }] },
        mine: { baseUrl: 'https://mine.example.com/v1', api: 'openai-completions' },
      },
    }),
  )
  // 名称对不上内置厂家、地址也留空：apiBaseUrl 给不出地址
  await usePiApi({
    id: 'relay',
    name: '自建中转',
    provider: 'relay',
    protocol: 'openai-chat',
    baseUrl: '',
    apiKey: 'sk-x',
    models: ['m'],
  })
  await prepareAuth('pi')
  const { providers } = readModels()
  // 旧 provider 被清掉：不会继续把请求和密钥发给用户已经清掉的旧地址
  assert.equal(providers.relay, undefined)
  assert.ok(providers.mine)
  assert.ok(urlsValid(providers))
})

test('同一个 CLI 同时替几家跑：各写各的条目，用账号跑的那一轮也不删；从设置里删掉、改了名才清', async () => {
  const mine = { baseUrl: 'https://mine.example.com/v1', api: 'openai-completions', models: [] }
  writeFileSync(modelsFile, JSON.stringify({ providers: { mine } }))
  const { runSettings, agentRun } = await import('../shared/settings.ts')
  const { syncCliAuths } = await import('./accounts.ts')
  const relay = (id: string, name: string, model: string) =>
    // 两家是同一个地址的两把密钥：清旧条目时按地址认，不能互相当成对方改名前留下的
    ({
      id,
      name,
      protocol: 'openai-chat',
      baseUrl: 'https://relay.example.com/v1',
      apiKey: `sk-${id}`,
      models: [model],
    })
  const s = await getSettings()
  const settings = await saveSettings({
    ...s,
    apis: [relay('one', 'relay-one', 'm1'), relay('two', 'relay-two', 'm2')].map((a) => ApiConfig.parse(a)),
    clis: { ...s.clis, pi: { ...s.clis.pi, enabled: true, authMode: 'account', apiId: '' } },
  })
  const via = (model: string) => runSettings(settings, agentRun({ cli: 'pi', model }, settings))
  const names = () => Object.keys(readModels().providers).sort()
  // 两个对话同时启动：读改写排着队来，后写的不会把先写的盖掉
  await Promise.all([
    prepareAuth('pi', { settings: via('one::m1') }),
    prepareAuth('pi', { settings: via('two::m2') }),
    prepareAuth('pi', { settings: via('one::m1') }),
  ])
  assert.deepEqual(names(), ['mine', 'relay-one', 'relay-two'])
  // 用账号跑的一轮：上面两个对话可能还开着
  await prepareAuth('pi', { settings: via('') })
  assert.deepEqual(names(), ['mine', 'relay-one', 'relay-two'])
  // 一家删掉、一家改名：旧名字的都清掉，用户自己的不动
  const [one] = settings.apis
  const next = await saveSettings({ ...settings, apis: [{ ...one, name: 'renamed' }] })
  await syncCliAuths(settings, next)
  assert.deepEqual(names(), ['mine'])
})
