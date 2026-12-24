/** 提炼经验用谁：设置里指定的优先，没指定跟着对话这一轮实际用的。运行：npm run test:unit */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Settings, type Agent, type Task } from '../../shared/schema.ts'
import { experienceRun } from './ai.ts'

const settings = Settings.parse({
  defaultCli: 'claude',
  apis: [{ id: 'ds', name: 'DS', protocol: 'anthropic', baseUrl: 'https://a.example.com', models: ['m1', 'm2'] }],
})
const agent = { id: 'a1', cli: 'codex', model: 'gpt-x', effort: '' } as Agent
const task = (over: Partial<Task> = {}) => ({ mode: 'chat', agentId: 'a1', cli: '', model: '', ...over }) as Task
const who = (exp: { cli?: string; model?: string }, tk?: Task) => {
  const r = experienceRun({ ...settings.experience, cli: '', model: '', ...exp }, settings, tk && agent, tk)
  return [r.cli, r.api, r.model]
}

test('提炼经验用谁：设置里指定的供应商、CLI 优先；没指定跟着对话，对话里换过供应商的跟着换', () => {
  assert.deepEqual(who({ model: 'ds::m2' }, task()).slice(1), ['ds', 'm2'])
  assert.deepEqual(who({ cli: 'claude', model: 'opus-x' }, task()), ['claude', '', 'opus-x'])
  // 只写了裸模型名：是给对话那个 CLI 的，不能拿去问默认 CLI
  assert.deepEqual(who({ model: 'gpt-y' }, task()), ['codex', '', 'gpt-y'])
  assert.deepEqual(who({}, task()), ['codex', '', 'gpt-x'])
  assert.deepEqual(who({}, task({ model: 'ds::m1' })).slice(1), ['ds', 'm1'])
  assert.equal(who({})[0], 'claude', '项目设置里的评审没有对话可跟，用默认的')
})
