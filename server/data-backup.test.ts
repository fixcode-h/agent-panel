import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

// 导入会写数据目录：换成临时目录，不碰真实的用户数据
const dir = mkdtempSync(path.join(tmpdir(), 'agent-panel-backup-'))
process.env.AGENT_PANEL_DATA = path.join(dir, 'data')

const { Hono } = await import('hono')
const { dataApi, withoutSecrets, withLocalSecrets } = await import('./data.ts')
const { Settings } = await import('../shared/schema.ts')

const app = () => {
  const a = new Hono()
  const sampler = { snapshot: async () => ({}) } as unknown as Parameters<typeof dataApi>[0]['memory']
  a.route('/data', dataApi({ running: () => 0, memory: sampler }))
  return a
}

const backup = (files: Record<string, string>, kinds = ['settings']) => ({
  app: 'agent-panel',
  version: 1,
  exportedAt: '2025-01-01T00:00:00.000Z',
  kinds,
  files: Object.fromEntries(Object.entries(files).map(([k, v]) => [k, Buffer.from(v).toString('base64')])),
})

test('导入：带反斜杠、冒号的路径一律拒，不会在 Windows 上写出数据目录', async () => {
  for (const rel of ['config/..\\..\\..\\evil.txt', 'settings.json:stream', 'C:/evil.txt', '..\\evil.txt']) {
    const res = await app().request('/data/import', {
      method: 'POST',
      body: JSON.stringify(backup({ [rel]: 'x' })),
    })
    assert.equal(res.status, 400, `${rel} 应该被拒`)
  }
  assert.ok(!existsSync(path.join(dir, 'evil.txt')))
})

test('导出去掉全部密钥，导入时 CLI 环境变量沿用本机的值', () => {
  const s = Settings.parse({
    apis: [{ id: 'a1', name: 'x', apiKey: 'sk-xxxx' }],
    clis: { claude: { env: [{ key: 'TOKEN', value: 'your-api-key' }] } },
  })
  const b64 = withoutSecrets(Buffer.from(JSON.stringify(s)).toString('base64'))
  assert.ok(b64)
  const out = Settings.parse(JSON.parse(Buffer.from(b64, 'base64').toString('utf8')))
  assert.equal(out.apis[0].apiKey, '')
  assert.equal(out.clis.claude.env[0].value, '')
  assert.equal(out.clis.claude.env[0].key, 'TOKEN', '变量名保留，值清空')
  const back = withLocalSecrets(out, s)
  assert.equal(back.clis.claude.env[0].value, 'your-api-key')
})

test('导入自己的备份：供应商的密钥不进设置文件，导完照样用得上；花费账本不跟着导出、导入、清空', async () => {
  const { getSettings, updateSettings } = await import('./settings.ts')
  const { DATA_VERSION } = await import('./migrations/index.ts')
  const data = process.env.AGENT_PANEL_DATA!
  mkdirSync(data, { recursive: true })
  writeFileSync(path.join(data, 'data-version.json'), JSON.stringify({ version: DATA_VERSION, history: [] }))
  const key = 'backup-key-for-test-4444'
  await updateSettings((s) => Settings.parse({ ...s, apis: [{ id: 'a1', name: '甲', apiKey: key }] }))
  for (const d of ['tasks', 'usage']) mkdirSync(path.join(data, d), { recursive: true })
  const ledger = path.join(data, 'usage', 'ledger-2026-12.json')
  writeFileSync(ledger, '{"mine":1}')
  const exported = await app().request('/data/export?kinds=config,tasks')
  const text = await exported.text()
  assert.doesNotMatch(Buffer.from(JSON.parse(text).files['settings.json'], 'base64').toString(), /for-test/)
  assert.ok(!Object.keys(JSON.parse(text).files).some((f) => f.startsWith('usage/')))

  const post = async (url: string, body: string) => {
    const res = await app().request(url, { method: 'POST', body })
    assert.equal(res.status, 200, await res.text())
  }
  await post('/data/import', text)
  assert.doesNotMatch(readFileSync(path.join(data, 'settings.json'), 'utf8'), /for-test/)
  assert.equal((await getSettings()).apis[0].apiKey, key)

  await post('/data/clear', JSON.stringify({ kind: 'tasks' }))
  // 清零了的话全局上限就管不住了
  assert.equal(readFileSync(ledger, 'utf8'), '{"mine":1}')
})

test('老设置里还留着已去掉的联网搜索密钥：导出时整段丢掉，不跟着备份带出去', () => {
  const raw = { webSearch: { provider: 'deepseek', key: 'your-api-key' } }
  const b64 = withoutSecrets(Buffer.from(JSON.stringify(raw)).toString('base64'))
  assert.ok(b64)
  const text = Buffer.from(b64, 'base64').toString('utf8')
  assert.ok(!text.includes('webSearch') && !text.includes('your-api-key'), text)
})

test('导出时设置解析不了：整份不导出，不把原文连密钥带出去', () => {
  assert.equal(withoutSecrets(Buffer.from('{not json').toString('base64')), null)
})
