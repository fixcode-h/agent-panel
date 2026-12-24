/**
 * 「能不能开始用」的检查：哪些条件必须满足、哪些只提示；角色和工作流按实际由谁跑判断。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Agent, Settings, Workflow, type CliStatus } from '@shared/schema'
import { agentChecks, isReady, workflowChecks, type Check } from '@/lib/readiness'

const check = (ok: boolean, optional = false): Check => ({ ok, label: '', hint: '', optional })
const cli = (id: string, installed: boolean) =>
  ({ id, isDefault: id === 'claude', name: id, installed, enabled: true, version: '1.0.0' }) as CliStatus

test('isReady：可选项没满足也算就绪，必选项没满足就不算', () => {
  assert.equal(isReady([check(true), check(false, true)]), true)
  assert.equal(isReady([check(true), check(false)]), false)
  assert.equal(isReady([]), true)
})

// 默认 Agent（claude）没装，装着的是 codex：以前只看默认 Agent，配了 API 也一直显示「没准备好」
const clis = [cli('claude', false), cli('codex', true)]
const plain = Settings.parse({ defaultCli: 'claude' })
const withApi = Settings.parse({
  defaultCli: 'claude',
  apis: [
    {
      id: 'relay',
      name: '中转',
      protocol: 'openai-responses',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-xxxx',
      models: ['big', 'small'],
    },
  ],
  tiers: { high: { model: 'relay::big' }, medium: { model: '' }, low: { model: 'relay::small' } },
})
const role = (v: object = {}) =>
  Agent.parse({ id: 'r', name: '评审', instructions: '看代码', createdAt: '', updatedAt: '', ...v })

test('角色：默认 Agent 没装但三档走的是别的 Agent 能跑的供应商，算就绪；没配时指到那个 Agent 的设置页', () => {
  assert.equal(isReady(agentChecks(role(), { clis, settings: withApi })), true)
  assert.equal(isReady(agentChecks(role({ model: '@medium' }), { clis, settings: withApi })), true)

  const bad = agentChecks(role(), { clis, settings: plain })
  assert.equal(isReady(bad), false)
  assert.equal(bad.find((c) => !c.ok)?.goto, 'cli:claude')
})

test('角色：选的供应商被删了，不管哪个 Agent 装着都不算就绪，指到「模型」页', () => {
  const checks = agentChecks(role({ model: 'gone::big' }), { clis, settings: withApi })
  assert.equal(isReady(checks), false)
  assert.equal(checks.find((c) => !c.ok)?.goto, 'models')
})

test('工作流：节点按档位执行，角色点名的 Agent 没装不影响；用到的那一档跑不起来才报', () => {
  const pinned = role({ cli: 'claude' })
  const flow = (tier: string) =>
    Workflow.parse({
      id: 'w',
      createdAt: '',
      updatedAt: '',
      name: 'w',
      mainAgentId: 'r',
      document: '说明',
      flows: [
        {
          id: 'main',
          entry: true,
          nodes: [{ id: 'n', title: '改代码', kind: 'agent', tier }],
          edges: [{ id: 'e', from: 'start', to: 'n' }],
        },
      ],
    })
  const team = (s: Settings) =>
    workflowChecks(flow('high'), [pinned], { clis, settings: s }).find((c) => c.label === '团队成员都可运行')
  assert.equal(team(withApi)?.ok, true)
  assert.equal(team(plain)?.ok, false)
})
