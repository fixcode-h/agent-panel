import assert from 'node:assert/strict'
import test from 'node:test'
import { apiInjection, PANEL_KEY_ENV, type ApiConfig, type ApiProtocol } from '../../shared/accounts.ts'
import { getCli } from '../../shared/clis.ts'
import { CliSettings, Settings } from '../../shared/schema.ts'
import { cliSettings } from '../../shared/settings.ts'

// 密钥只在启动 CLI 时用环境变量带过去：默认写的配置文件、命令行参数里都不能出现密钥本身
const KEY = 'sk-xxxx-test'

const api = (protocol: ApiProtocol): ApiConfig => ({
  id: 'a1',
  name: 'relay "x"',
  provider: 'relay',
  protocol,
  baseUrl: 'https://relay.example.com/v1',
  endpoints: {},
  apiKey: KEY,
  authHeader: 'x-api-key',
  models: ['m'],
  modelProtocols: {},
  modelMap: {},
  modelEfforts: {},
  maxConcurrent: 0,
})

const cases: [string, ApiProtocol][] = [
  ['claude', 'anthropic'],
  ['codex', 'openai-responses'],
  ['commandcode', 'openai-chat'],
  ['pi', 'openai-chat'],
]

for (const [cli, protocol] of cases) {
  test(`${cli}：密钥走环境变量，默认写的配置和参数里没有密钥`, () => {
    const inj = apiInjection(getCli(cli)!.auth!, api(protocol))
    assert.ok(
      inj.env.some((e) => e.value === KEY),
      '密钥要在环境变量里',
    )
    assert.ok(!JSON.stringify(inj.edits).includes(KEY), '默认写的配置里不能有密钥')
    // 命令行参数会出现在进程列表里，本机其他用户也看得到
    assert.ok(!inj.args.join(' ').includes(KEY), '命令行参数里不能有密钥')
    assert.ok(!JSON.stringify(inj.configCleanup).includes(KEY))
  })
}

test('Codex：provider 全部用 -c 参数给，密钥用 env_key 指向面板的环境变量', () => {
  const inj = apiInjection(getCli('codex')!.auth!, api('openai-responses'))
  assert.deepEqual(inj.edits, [])
  const values = inj.args.filter((_, i) => inj.args[i - 1] === '-c')
  assert.ok(values.includes('model_provider="relay"'))
  assert.ok(values.includes('model_providers.relay.base_url="https://relay.example.com/v1"'))
  assert.ok(values.includes('model_providers.relay.wire_api="responses"'))
  assert.ok(values.includes(`model_providers.relay.env_key="${PANEL_KEY_ENV}"`))
  // 名字里的引号按 TOML 字符串转义，不把参数弄坏
  assert.ok(values.includes('model_providers.relay.name="relay \\"x\\""'))
  assert.deepEqual(inj.env, [{ key: PANEL_KEY_ENV, value: KEY }])
})

test('Pi / Command Code：配置里的密钥写成对环境变量的引用', () => {
  const pi = apiInjection(getCli('pi')!.auth!, api('openai-chat')).edits[0]
  assert.equal((pi.set['providers.relay'] as { apiKey: string }).apiKey, `$${PANEL_KEY_ENV}`)
  const cc = apiInjection(getCli('commandcode')!.auth!, api('openai-chat')).edits[0]
  assert.equal((cc.set['provider.relay'] as { apiKey: string }).apiKey, `$${PANEL_KEY_ENV}`)
})

test('打开「也写进配置文件」才写含密钥的配置；Command Code 不认配置里的明文密钥，不给这个选项', () => {
  for (const cli of ['claude', 'codex', 'pi']) {
    const [, protocol] = cases.find((c) => c[0] === cli)!
    const inj = apiInjection(getCli(cli)!.auth!, api(protocol))
    assert.ok(JSON.stringify(inj.configEdits).includes(KEY), `${cli} 的 configEdits 要写密钥`)
  }
  assert.deepEqual(getCli('commandcode')!.auth!.api!.configEdits, [])
})

test('cliSettings：API 方式把密钥加进环境变量，API 参数单独给出', () => {
  const settings = Settings.parse({
    apis: [api('openai-responses')],
    clis: { codex: CliSettings.parse({ authMode: 'api', apiId: 'a1', extraArgs: ['--own'] }) },
  })
  const cs = cliSettings(settings, 'codex')
  assert.equal(cs.env.find((e) => e.key === PANEL_KEY_ENV)?.value, KEY)
  assert.equal(cs.apiWriteConfig, false)
  assert.ok(cs.extraArgs.includes('--own'))
  assert.ok(!cs.apiArgs.includes('--own'))
  assert.ok(cs.apiArgs.includes('model_provider="relay"'))
})
