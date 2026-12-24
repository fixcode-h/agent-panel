/**
 * 停在等下一句的 CLI 进程还能不能接着用。运行：node scripts/unit-tests.mjs --files=server/exec/still-current.test.ts
 */
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { convRun } from '../../shared/providers/redirect.ts'
import { Settings, type Agent, type Task } from '../../shared/schema.ts'

process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'agent-panel-still-current-'))
const { makeStillCurrent } = await import('./still-current.ts')
const { saveSettings, updateSettings } = await import('../settings.ts')

const DS = { id: 'ds', name: 'DeepSeek', protocol: 'anthropic', apiKey: 'your-api-key', models: ['deepseek-flash'] }
const settings = Settings.parse({ apis: [DS, { ...DS, id: 'relay', name: '中转', baseUrl: 'https://r.example.com' }] })
const found = { id: '', cli: '', model: '', effort: '' } as Agent
const setup = (model: string) => {
  const task = { id: 't1', mode: 'chat', agentId: '', cli: '', model, effort: '' } as Task
  const run = convRun(found, task, settings)
  return { task, still: makeStillCurrent({ task, found, settings, run, cwd: '/p' }) }
}

test('同名模型换了一家供应商：旧进程不能再接下一句，不然请求还发到原来那家', () => {
  const { task, still } = setup('ds::deepseek-flash')
  assert.equal(still(), true)
  task.model = 'relay::deepseek-flash'
  assert.equal(still(), false)
})

test('换到备用供应商、点「换回去」：对话自己选的没变，也要按改道重开', () => {
  const { task, still } = setup('ds::deepseek-flash')
  const at = '2026-12-24T00:00:00.000Z'
  task.quotaResume = {
    swaps: [{ from: 'ds::*', to: { cli: '', model: 'relay::deepseek-flash' }, at }],
  } as Task['quotaResume']
  assert.equal(still(), false)
  task.quotaResume = undefined
  assert.equal(still(), true)
})

test('这家供应商在设置里换了密钥：旧进程还拿着停掉的那把，下一句要重开；改别的一家不影响', async () => {
  await saveSettings(settings)
  const { still } = setup('ds::deepseek-flash')
  const put = (id: string) =>
    updateSettings((s) => ({ ...s, apis: s.apis.map((a) => (a.id === id ? { ...a, apiKey: 'your-new-key' } : a)) }))
  await put('relay')
  assert.equal(still(), true)
  await put('ds')
  assert.equal(still(), false)
})
