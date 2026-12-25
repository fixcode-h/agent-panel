import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Settings } from '../schema.ts'
import { agentRun, runModelName } from '../settings.ts'
import { cheapRun } from './cheap.ts'

test('小活用谁：有全局弱档用它；没启用的跟着对话，点名了供应商的就用那家', () => {
  const settings = Settings.parse({
    defaultCli: 'claude',
    clis: { claude: { tiers: { low: { model: 'claude-low' } } }, codex: { tiers: { low: { model: 'codex-low' } } } },
    apis: [{ id: 'ds', name: 'DS', protocol: 'anthropic', baseUrl: 'https://a.example.com', models: ['big', 'small'] }],
  })
  const who = (s: Settings, started?: ReturnType<typeof agentRun>) => {
    const r = cheapRun(s, started)
    return [r.cli, r.api, r.model]
  }
  // 老用户没启用全局三档：和以前一样，对话用哪个 CLI 就用它的低档，停用了才换默认的
  const codex = agentRun({ cli: 'codex', model: '' }, settings)
  assert.deepEqual(who(settings, codex), ['codex', '', 'codex-low'])
  const off = Settings.parse({ ...settings, clis: { ...settings.clis, codex: { enabled: false } } })
  assert.deepEqual(who(off, codex), ['claude', '', 'claude-low'])
  assert.deepEqual(who(settings), ['claude', '', 'claude-low'])
  // 对话点名了一家供应商：CLI 自己的低档不是那家的模型。这家的模型目录里认不出来，照用点名的
  const picked = agentRun({ cli: '', model: 'ds::big' }, settings)
  assert.deepEqual(who(settings, picked).slice(1), ['ds', 'big'])
  const on = Settings.parse({ ...settings, tiers: { low: { model: 'ds::small' } } })
  assert.deepEqual(who(on, codex).slice(1), ['ds', 'small'])
})

test('走供应商、没配三档：换成那家便宜的模型，不按对话那个贵的算', () => {
  const ds = {
    id: 'ds',
    name: 'DeepSeek',
    protocol: 'anthropic',
    apiKey: 'sk-xxxx',
    models: ['deepseek-v4-pro', 'deepseek-flash'],
  }
  const s = Settings.parse({ defaultCli: 'claude', apis: [ds] })
  const who = (r: ReturnType<typeof agentRun>, on = s) => {
    const x = cheapRun(on, r)
    return [x.api, runModelName(x, on), x.problem]
  }
  // 对话点名了这家的贵模型
  assert.deepEqual(who(agentRun({ cli: '', model: 'ds::deepseek-v4-pro' }, s)), ['ds', 'deepseek-flash', undefined])
  // 本来就用便宜的：不动
  assert.deepEqual(who(agentRun({ cli: '', model: 'ds::deepseek-flash' }, s)), ['ds', 'deepseek-flash', undefined])
  // 这个 CLI 绑了这家、没给它配弱档：以前会落到列表里的第一个（贵的）
  const bound = Settings.parse({ ...s, clis: { claude: { authMode: 'api', apiId: 'ds' } } })
  const run = agentRun({ cli: 'claude', model: '' }, bound)
  assert.equal(run.api, 'ds')
  assert.deepEqual(who(run, bound), ['ds', 'deepseek-flash', undefined])
  // 用户给这个 CLI 配了弱档：按他配的
  const set = Settings.parse({
    ...bound,
    clis: { claude: { ...bound.clis.claude, tiers: { low: { model: 'deepseek-v4-pro' } } } },
  })
  assert.deepEqual(who(agentRun({ cli: 'claude', model: '' }, set), set), ['ds', 'deepseek-v4-pro', undefined])
  // 只设了默认模型的不算配过弱档：默认的那个贵，照样换成便宜的
  const only = Settings.parse({ ...s, clis: { claude: { ...bound.clis.claude, defaultModel: 'deepseek-v4-pro' } } })
  assert.deepEqual(who(agentRun({ cli: 'claude', model: '' }, only), only), ['ds', 'deepseek-flash', undefined])
  // 目录里认不出来的模型：没法判断哪个便宜，照用对话的
  const own = Settings.parse({
    ...s,
    apis: [{ ...ds, name: '自建', baseUrl: 'http://127.0.0.1:1', models: ['a', 'b'] }],
  })
  assert.deepEqual(who(agentRun({ cli: '', model: 'ds::b' }, own), own), ['ds', 'b', undefined])
})

test('一家有几个厂商的模型：只在正用的那个厂商里挑，翻译、语音这类不是聊天的不挑；没有便宜的就照用', () => {
  const models = [
    'deepseek-flash',
    'qwen-mt-flash',
    'qwen3.8-flash-asr',
    'qwen3.8-max',
    'qwen3.8-flash',
    'glm-5.3',
    'kimi-k3',
  ]
  const hub = { id: 'hub', name: '聚合', protocol: 'anthropic', apiKey: 'sk-xxxx', models }
  const s = Settings.parse({ defaultCli: 'claude', apis: [hub] })
  const pick = (m: string) => runModelName(cheapRun(s, agentRun({ cli: '', model: `hub::${m}` }, s)), s)
  assert.equal(pick('qwen3.8-max'), 'qwen3.8-flash')
  assert.equal(pick('glm-5.3'), 'glm-5.3')
  assert.equal(pick('kimi-k3'), 'kimi-k3')
})
