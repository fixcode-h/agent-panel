/**
 * 对话里换供应商、点「换回去」，和第一次启用全局三档时老对话留在原来的 CLI 上。
 * 运行：node scripts/unit-tests.mjs --files=server/tasks/patch-provider.test.ts
 */
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { Task as TaskT } from '../../shared/schema.ts'
import type { TasksScope } from './scope.ts'
import type { Live } from './types.ts'

process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'agent-panel-patch-'))
const { createTaskStore } = await import('./store.ts')
const { patchRoute } = await import('./routes/actions/patch.ts')
const { pinSessions } = await import('./pin-cli.ts')
const { saveSettings } = await import('../settings.ts')
const { Settings, TaskData } = await import('../../shared/schema.ts')

const api = (id: string, name: string, protocol: string, models: string[]) => ({
  id,
  name,
  apiKey: 'your-api-key',
  protocol,
  models,
})
const settings = (more: object = {}) =>
  Settings.parse({
    language: 'zh',
    apis: [api('ds', 'DeepSeek', 'anthropic', ['flash']), api('xa', 'xAI Grok', 'openai-chat', ['grok-5'])],
    ...more,
  })
await saveSettings(settings())
const store = createTaskStore()
const s = {
  store,
  live: new Map<string, Live>(),
  deps: { agents: { list: async () => [] } },
  prewarmChat: async (t: TaskT) => t,
  bad: (c: { json: (x: unknown, n: number) => Response }, error: string, n = 400) => c.json({ error }, n),
} as unknown as TasksScope
const conv = async (over: object) =>
  (await store.create(TaskData.parse({ projectId: '', title: '对话', mode: 'chat', status: 'done', ...over }))).id
async function patch(id: string, body: object) {
  const r = await patchRoute(s).request(`/${id}`, { method: 'PATCH', body: JSON.stringify(body) })
  assert.equal(r.status, 200, await r.clone().text())
  return (await store.get(id))!
}
const swaps = [{ from: 'ds::*', to: { cli: '', model: 'xa::grok-5' }, at: '2026-12-24T00:00:00.000Z' }]

test('只选了「哪家的哪个模型」：以前点名的 CLI 不再算数（它跑不了那家），会话开在谁那里记下来，对话里写一行带供应商', async () => {
  const id = await conv({ cli: 'claude', model: 'ds::flash', sessions: { '': 's1' } })
  const t = await patch(id, { model: 'xa::grok-5' })
  assert.deepEqual([t.cli, t.model, t.sessionCli], ['', 'xa::grok-5', 'claude'])
})

test('同一个 CLI 里同名模型换了一家：对话里写得出换了谁', async () => {
  await saveSettings(
    settings({ apis: [api('ds', 'DeepSeek', 'anthropic', ['m']), api('r', '中转', 'anthropic', ['m'])] }),
  )
  const id = await conv({ model: 'ds::m' })
  const line = (await patch(id, { model: 'r::m' })).messages.at(-1)?.text ?? ''
  assert.match(line, /中转.*DeepSeek/)
  await saveSettings(settings())
})

test('换到备用以后：点「换回去」只清改道，原来选的模型就回来了；自己另选模型也清，改强度不清', async () => {
  const quotaResume = { n: 2, swaps }
  const id = await conv({ model: 'ds::flash', quotaResume })
  assert.ok((await patch(id, { effort: 'high' })).quotaResume?.swaps?.length)
  const back = await patch(id, { clearSwaps: true })
  assert.deepEqual([back.model, back.quotaResume?.swaps, back.quotaResume?.n], ['ds::flash', undefined, 2])
  assert.ok(!('clearSwaps' in back), '不是对话的字段，不能存进去')
  const own = await conv({ model: 'ds::flash', quotaResume })
  assert.equal((await patch(own, { model: 'ds::flash' })).quotaResume?.swaps, undefined)
  // 工作流的节点也靠它换：不能改模型，但能换回去
  const flow = await conv({ mode: 'workflow', quotaResume })
  assert.equal((await patch(flow, { clearSwaps: true })).quotaResume?.swaps, undefined)
})

test('第一次填全局三档：会话开在别的 CLI 里的老对话留在原来的 CLI，之后再改三档不再动', async () => {
  const before = settings()
  const after = settings({ tiers: { high: { model: 'xa::grok-5' } } })
  const [old, none] = [await conv({ sessionCli: 'claude', sessions: { '': 's1' } }), await conv({})]
  await pinSessions(s, before, after)
  const cliOf = async (id: string) => (await store.get(id))!.cli
  assert.deepEqual([await cliOf(old), await cliOf(none)], ['claude', ''])
  const later = await conv({ sessionCli: 'claude', sessions: { '': 's1' } })
  await pinSessions(s, after, settings({ tiers: { high: { model: 'ds::flash' } } }))
  assert.equal(await cliOf(later), '')
})
