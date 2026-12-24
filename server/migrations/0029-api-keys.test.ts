import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

const root = mkdtempSync(path.join(tmpdir(), 'agent-panel-0029-'))
process.env.AGENT_PANEL_DATA = path.join(root, 'default')
const { apiKeys } = await import('./0029-api-keys.ts')
const { secretStore } = await import('../secrets/store.ts')
test.after(() => rmSync(root, { recursive: true, force: true }))

const [OLD, KEY] = ['migrate-key-for-test-0000', 'migrate-key-for-test-1111']
/** 旧版本写的设置：带着这一版不认识的字段，都要原样留着 */
const settings = (apiKey: string) => ({
  someday: { keep: 1 },
  apis: [
    { id: 'a', name: '甲', apiKey, extra: true },
    { id: 'b', name: '乙', apiKey: '' },
  ],
})
let n = 0
function setup(apiKey: string) {
  const dir = path.join(root, `d${n++}`)
  mkdirSync(dir)
  const file = path.join(dir, 'settings.json')
  const write = (s: unknown) => writeFileSync(file, JSON.stringify(s))
  write(settings(apiKey))
  const logs: string[] = []
  const run = () =>
    apiKeys.run({ dataDir: dir, backup: async () => {}, moveToBackup: async () => {}, log: (m) => logs.push(m) })
  const read = () => JSON.parse(readFileSync(file, 'utf8'))
  return { dir, file, write, run, read, logs, keys: async () => (await secretStore(dir).all('api')).values }
}

test('密钥搬进加密存放，文件里抹空、别的原样；再跑一遍什么都不动', async () => {
  const m = setup(KEY)
  await m.run()
  assert.deepEqual([m.read(), await m.keys()], [settings(''), { a: KEY }])
  const at = [m.file, path.join(m.dir, 'secrets', 'store.json')].map((f) => statSync(f).mtimeMs)
  await m.run()
  assert.deepEqual(
    [m.file, path.join(m.dir, 'secrets', 'store.json')].map((f) => statSync(f).mtimeMs),
    at,
  )
  assert.doesNotMatch(m.logs.join(), /for-test/, '日志里不能带出来')
})

test('两边都有时以文件里的为准：退回旧版本又填过的、存完加密还没抹明文就断电的，重跑都对', async () => {
  for (const before of [OLD, KEY]) {
    const m = setup(KEY)
    await secretStore(m.dir).update('api', { a: before, b: 'other-key' })
    await m.run()
    assert.deepEqual([m.read(), await m.keys()], [settings(''), { a: KEY, b: 'other-key' }])
  }
})

test('加密存放坏了：明文留在文件里，不当成迁移失败（不然后面的迁移再也跑不了）', async () => {
  const m = setup(KEY)
  mkdirSync(path.join(m.dir, 'secrets'))
  writeFileSync(path.join(m.dir, 'secrets', 'store.json'), '{ 坏的')
  await m.run()
  assert.deepEqual(m.read(), settings(KEY))
  assert.match(m.logs.join(), /没能搬进加密存放/)
})
