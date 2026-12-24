/** 供应商的密钥：设置文件里没有原文、重启读得回、加密存放出问题时一把都不丢 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { beforeEach } from 'node:test'

const dir = mkdtempSync(path.join(tmpdir(), 'agent-panel-api-keys-'))
process.env.AGENT_PANEL_DATA = dir
process.env.LANG = 'zh_CN.UTF-8'
const { Settings } = await import('../../shared/schema.ts')
const { resetCaches } = await import('../store.ts')
const { getSettings, retryLostKeys, saveSettings, updateSettings } = await import('../settings.ts')
const { lostApiKeys, lostKeyText } = await import('./api-keys.ts')
const { secretStore } = await import('./store.ts')
test.after(() => rmSync(dir, { recursive: true, force: true }))

const file = path.join(dir, 'settings.json')
const secret = (name: string) => path.join(dir, 'secrets', name)
const [ONE, TWO, NEW] = ['provider-key-for-test-1111', 'provider-key-for-test-2222', 'provider-key-for-test-3333']
const api = (id: string, apiKey = '') => ({ id, name: `家 ${id}`, baseUrl: `https://${id}.example/v1`, apiKey })
const stored = async () => (await secretStore(dir).all('api')).values
const onDisk = () => (JSON.parse(readFileSync(file, 'utf8')).apis as { apiKey: string }[]).map((a) => a.apiKey)
const keys = async () => (await getSettings()).apis.map((a) => a.apiKey)
/** 内存里的都丢掉重新读，和重启一样 */
const restart = resetCaches
const setKey = (id: string, apiKey: string) =>
  updateSettings((s) => ({ ...s, apis: s.apis.map((a) => (a.id === id ? { ...a, apiKey } : a)) }))
const rename = (userName: string) => updateSettings((s) => ({ ...s, userName }))

beforeEach(async () => {
  rmSync(path.join(dir, 'secrets'), { recursive: true, force: true })
  rmSync(file, { force: true })
  restart()
  await saveSettings(Settings.parse({ apis: [api('a', ONE), api('b', TWO)] }))
})

test('存下以后文件里搜不到原文，重启读得回；清掉、删掉供应商时加密存放里的也删', async () => {
  assert.doesNotMatch(readFileSync(file, 'utf8') + readFileSync(secret('store.json'), 'utf8'), /for-test/)
  restart()
  assert.deepEqual(await keys(), [ONE, TWO])
  await setKey('a', NEW)
  await rename('改别的')
  assert.deepEqual(await stored(), { a: NEW, b: TWO })
  await setKey('a', '')
  assert.deepEqual(await stored(), { b: TWO })
  await updateSettings((s) => ({ ...s, apis: [] }))
  assert.deepEqual(await stored(), {})
})

test('文件里有明文（手工填的、旧版本写的）：以它为准，读到就搬走', async () => {
  writeFileSync(file, JSON.stringify({ apis: [api('a', NEW), api('b')] }))
  restart()
  assert.deepEqual(await keys(), [NEW, TWO])
  assert.deepEqual(onDisk(), ['', ''])
  assert.deepEqual(await stored(), { a: NEW, b: TWO })
})

test('key 文件一时读不出来：过几秒读设置时自己再试，不记着「空」直到重启', async (t) => {
  const key = readFileSync(secret('key'))
  rmSync(secret('key'))
  mkdirSync(secret('key'))
  restart()
  assert.deepEqual(await keys(), ['', ''])
  rmSync(secret('key'), { recursive: true })
  writeFileSync(secret('key'), key)
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 5000 })
  assert.deepEqual([await keys(), lostApiKeys()], [[ONE, TWO], []])
})

test('key 文件不见了：说清是哪几家；存别的设置不会把密钥当成清掉的删了；放回来不用重启就好', async () => {
  const key = readFileSync(secret('key'))
  rmSync(secret('key'))
  restart()
  assert.deepEqual(await keys(), ['', ''])
  assert.deepEqual(lostApiKeys(), ['a', 'b'])
  assert.match(lostKeyText('a', await getSettings()), /家 a.*解不开了，请重新填/)
  await rename('照样能存')
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).userName, '照样能存')
  await assert.rejects(setKey('a', NEW), /不见了/, '重新填的存不进去要报出来')
  assert.deepEqual(onDisk(), ['', ''], '也不能改成明文落盘')
  writeFileSync(secret('key'), key)
  await retryLostKeys()
  assert.deepEqual(await keys(), [NEW, TWO], '刚填的留着，没填的找回来')
  await rename('再存一次')
  assert.deepEqual([lostApiKeys(), await stored()], [[], { a: NEW, b: TWO }])
})

test('换过 key（只有个别解不开）：重新填这一家就好', async () => {
  const s = JSON.parse(readFileSync(secret('store.json'), 'utf8'))
  s.api.a.tag = Buffer.alloc(16).toString('base64')
  writeFileSync(secret('store.json'), JSON.stringify(s))
  restart()
  assert.deepEqual([await keys(), lostApiKeys()], [['', TWO], ['a']])
  await setKey('a', NEW)
  restart()
  assert.deepEqual([await keys(), lostApiKeys()], [[NEW, TWO], []])
})

test('明文还没搬走、加密存放又坏了：明文留在文件里，存别的设置也不抹掉；修好以后搬走', async () => {
  const good = readFileSync(secret('store.json'), 'utf8')
  writeFileSync(secret('store.json'), '{ 坏的')
  const local = { ...api('c'), baseUrl: 'http://localhost:11434/v1' }
  writeFileSync(file, JSON.stringify({ apis: [api('a', NEW), api('b'), local] }))
  restart()
  assert.deepEqual(await keys(), [NEW, '', ''])
  assert.deepEqual(lostApiKeys(), ['b'], '本机的接口不用密钥，不说它丢了')
  await rename('存别的')
  assert.deepEqual(onDisk(), [NEW, '', ''], '这是唯一的一份')
  writeFileSync(secret('store.json'), good)
  await retryLostKeys()
  await rename('再存')
  assert.deepEqual([onDisk(), await keys(), await stored()], [['', '', ''], [NEW, TWO, ''], { a: NEW, b: TWO }])
})

test('运行中 secrets/ 被删掉：下一次存设置时补回来', async () => {
  rmSync(path.join(dir, 'secrets'), { recursive: true })
  await rename('随便改点什么')
  restart()
  assert.deepEqual(await keys(), [ONE, TWO])
})

test('设置文件没写成：删掉的供应商还在文件里，它的密钥不能先没了', async () => {
  renameSync(file, `${file}.keep`)
  mkdirSync(file)
  await assert.rejects(updateSettings((s) => ({ ...s, apis: s.apis.slice(1) })))
  rmdirSync(file)
  renameSync(`${file}.keep`, file)
  restart()
  assert.deepEqual(await keys(), [ONE, TWO])
})

test('设置文件坏了、按默认的跑：不当成用户把供应商全删了，修好以后密钥还在', async () => {
  const good = readFileSync(file, 'utf8')
  writeFileSync(file, JSON.stringify({ stepTimeoutMinutes: -1 }))
  restart()
  assert.deepEqual(await keys(), [])
  await rename('按默认的跑')
  writeFileSync(file, good)
  restart()
  assert.deepEqual(await keys(), [ONE, TWO])
})

test('导入的备份里没有某一家：它的密钥留着，换回来还能用', async () => {
  writeFileSync(file, JSON.stringify({ apis: [api('b')] }))
  restart()
  await rename('导入以后')
  assert.deepEqual(await stored(), { a: ONE, b: TWO })
})
