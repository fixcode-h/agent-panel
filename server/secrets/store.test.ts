/** 本机保密项：存进去的是密文、读得回原文、清空就删掉；密钥文件读不了、坏了、丢了时报错，绝不重新生成一把盖上去 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

const dir = mkdtempSync(path.join(tmpdir(), 'agent-panel-secrets-'))
process.env.AGENT_PANEL_DATA = dir
const { dropSecrets, getSecret, secretHints, secretStore, setSecret } = await import('./store.ts')
test.after(() => rmSync(dir, { recursive: true, force: true }))

test('存的是密文，读回原文，界面只拿到末 4 位', async () => {
  await setSecret('plugin:demo', 'token', 'u-abcdefghijklmnop1234')
  await setSecret('plugin:demo', 'short', 'abc')
  const raw = readFileSync(path.join(dir, 'secrets', 'store.json'), 'utf8')
  assert.ok(!raw.includes('abcdefghijklmnop'), '文件里不能有原文')
  assert.equal(await getSecret('plugin:demo', 'token'), 'u-abcdefghijklmnop1234')
  assert.deepEqual(await secretHints('plugin:demo'), { token: { tail: '1234' }, short: { tail: '' } })
  assert.equal(await getSecret('plugin:other', 'token'), '', '别的命名空间读不到')
})

test('空串删掉，删插件时整个命名空间清掉', async () => {
  await setSecret('plugin:demo', 'short', '')
  assert.deepEqual(Object.keys(await secretHints('plugin:demo')), ['token'])
  await dropSecrets('plugin:demo')
  assert.equal(await getSecret('plugin:demo', 'token'), '')
})

test('密文被改坏时当没设置', async () => {
  await setSecret('plugin:demo', 'token', 'u-zzzzzzzzzzzz')
  const f = path.join(dir, 'secrets', 'store.json')
  const s = JSON.parse(readFileSync(f, 'utf8'))
  s['plugin:demo'].token.tag = Buffer.alloc(16).toString('base64')
  writeFileSync(f, JSON.stringify(s))
  assert.equal(await getSecret('plugin:demo', 'token'), '')
  assert.deepEqual(await secretHints('plugin:demo'), {})
})

test('第一次用时几项同时存：只生成一把 key，都读得回来', async () => {
  const s = secretStore(path.join(dir, 'fresh'))
  const names = ['a', 'b', 'c', 'd']
  await Promise.all(names.map((n) => s.update('ns', { [n]: `value-${n}` })))
  assert.deepEqual((await s.all('ns')).values, Object.fromEntries(names.map((n) => [n, `value-${n}`])))
})

// 以前 key 一时读不出来就重新生成一把，存着的全部解不开；store.json 读不出来当成空的，下一次存就把别的盖掉
test('key 文件读不了、长度不对、不见了：读和存都报错，两个文件都不动；放回来就好', async () => {
  const home = path.join(dir, 'broken-key')
  const s = secretStore(home)
  await s.update('ns', { token: 'keep-me' })
  const [keyFile, file] = ['key', 'store.json'].map((f) => path.join(home, 'secrets', f))
  const [key, body] = [readFileSync(keyFile), readFileSync(file, 'utf8')]
  const cases: [string, () => void, RegExp][] = [
    // 用 root 跑测试时改权限拦不住读，换成同名的目录：一样是「在，但读不了」
    ['读不了', () => mkdirSync(keyFile), /读不了/],
    ['长度不对', () => writeFileSync(keyFile, key.subarray(0, 7)), /32 字节，现在是 7/],
    ['不见了', () => {}, /不见了/],
  ]
  for (const [name, breakIt, why] of cases) {
    rmSync(keyFile, { recursive: true })
    breakIt()
    await assert.rejects(s.get('ns', 'token'), why, name)
    await assert.rejects(s.update('ns', { other: 'x' }), why, name)
    const at = await s.all('ns')
    assert.deepEqual([at.values, at.lost], [{}, ['token']], name)
    assert.match(at.error ?? '', why)
    assert.equal(readFileSync(file, 'utf8'), body, `${name}：存着的不动`)
    if (name === '不见了') assert.throws(() => readFileSync(keyFile), '没有自己生成一把')
    writeFileSync(`${keyFile}.good`, key)
    rmSync(keyFile, { recursive: true, force: true })
    renameSync(`${keyFile}.good`, keyFile)
    assert.equal(await s.get('ns', 'token'), 'keep-me', `${name}：放回来就好了`)
  }
})

test('store.json 坏了：存一项报错，不当成空的盖掉', async () => {
  const home = path.join(dir, 'broken-store')
  const s = secretStore(home)
  await s.update('ns', { token: 'keep-me' })
  const file = path.join(home, 'secrets', 'store.json')
  const half = readFileSync(file, 'utf8').slice(0, 20)
  writeFileSync(file, half)
  await assert.rejects(s.update('ns', { other: 'x' }), /坏了/)
  await assert.rejects(s.get('ns', 'token'), /坏了/)
  assert.equal(readFileSync(file, 'utf8'), half)
})
