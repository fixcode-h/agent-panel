/**
 * 设置 →「模型」的换算：接管三档前后跑起来要一样、删供应商前列全谁在用、加完预先放进列表的模型。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Settings } from '@shared/schema'
import { agentRun } from '@shared/settings'
import { REF_TIERS } from '@shared/providers/tiers'
import { newApi, providerUses, startModels, takeOverTiers, vendorPatch } from './provider-ops'

const DS = {
  id: 'ds',
  name: 'DeepSeek',
  protocol: 'anthropic',
  apiKey: 'sk-xxxx',
  models: ['deepseek-v4-pro', 'deepseek-v4-flash'],
}

test('「改成在这里选」：接管以后每一档还是同一个 Agent、同一个模型、同一家', () => {
  const cases = [
    // 走账号，只填了高档
    { defaultCli: 'codex', clis: { codex: { tiers: { high: { model: 'gpt-x', effort: 'high' } } } } },
    // 绑着供应商
    {
      defaultCli: 'claude',
      apis: [DS],
      clis: {
        claude: {
          authMode: 'api',
          apiId: 'ds',
          apiProtocol: 'anthropic',
          tiers: { high: { model: 'deepseek-v4-pro' }, low: { model: 'deepseek-v4-flash' } },
        },
      },
    },
  ].map((v) => Settings.parse(v))
  for (const before of cases) {
    const after = { ...before, ...takeOverTiers(before) }
    for (const tier of REF_TIERS) {
      const at = (s: Settings) => {
        const { cli, api, effort, model } = agentRun({ cli: '', model: `@${tier}` }, s)
        return { cli, api, effort, model }
      }
      assert.deepEqual(at(after), at(before), `${before.defaultCli} ${tier}`)
    }
  }
})

test('删供应商前列出谁在用它：三档、点名它的角色、备用顺序、绑着它的 Agent；用别家的不算', () => {
  const settings = Settings.parse({
    apis: [DS],
    tiers: { high: { model: 'ds::deepseek-v4-pro' }, low: { model: 'kimi::k' } },
    quotaResume: { order: [{ model: 'kimi::k' }, { model: 'ds::deepseek-v4-flash' }] },
    clis: { claude: { authMode: 'api', apiId: 'ds' }, codex: { authMode: 'account', apiId: 'ds' } },
  })
  const agents = [
    { name: '评审', model: 'ds::deepseek-v4-pro' },
    { name: '测试', model: 'kimi::k' },
  ]
  assert.deepEqual(providerUses('ds', settings, agents), [
    { kind: 'tier', label: '高档' },
    { kind: 'agent', label: '评审' },
    { kind: 'fallback', label: '第 2 个备用' },
    { kind: 'cli', label: 'Claude Code' },
  ])
})

test('刚连上的一家：只放目录里认得的模型，向量这类不放；一个都不认得的照接口给的放', () => {
  const a = newApi('DeepSeek')
  assert.deepEqual(startModels(a, ['deepseek-v4-pro', 'some-embedding-3']), ['deepseek-v4-pro'])
  assert.deepEqual(startModels(newApi('自建'), ['my-model']), ['my-model'])
})

test('换厂家：自己填的地址留着，厂家的默认地址不留（留着会一直连到上一家）', () => {
  const a = newApi('DeepSeek')
  const own = { ...a, endpoints: { ...a.endpoints, anthropic: 'https://proxy.example.com' } }
  assert.equal(vendorPatch(own, 'MiniMax')?.endpoints?.anthropic, 'https://proxy.example.com')
  const old = { ...a, endpoints: { ...a.endpoints, anthropic: 'https://api.deepseek.com/anthropic' } }
  assert.equal(vendorPatch(old, 'MiniMax')?.endpoints?.anthropic, '')
})
