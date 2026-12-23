/** 三个小工具的配置文件：坏了要留档并告诉用户，同时改两处不能丢一处 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setLang } from '../../shared/i18n.ts'
import { FrpConfig } from '../../shared/tools/frp/schema.ts'

const data = await mkdtemp(path.join(os.tmpdir(), 'agent-panel-tool-config-'))
process.env.AGENT_PANEL_DATA = data
const frp = await import('./frp/store.ts')
const frpState = await import('./frp/state.ts')
const appProxy = await import('./app-proxy/store.ts')
const appProxyState = await import('./app-proxy/state.ts')
const pan = await import('./baidu-pan/store.ts')
const panState = await import('./baidu-pan/state.ts')
setLang('zh') // 断言对的是中文原文；服务端模块加载时会按系统语言设一次，所以放在引入之后
after(() => rm(data, { recursive: true, force: true }))

const put = async (file: string, body: string | Buffer) => {
  await mkdir(path.dirname(path.join(data, file)), { recursive: true })
  await writeFile(path.join(data, file), body)
}
const backups = async () =>
  (await readdir(path.join(data, 'broken')).catch(() => [])).filter((f) => !f.endsWith('.broken.json'))

test('配置文件坏了：原文件留档、页面上写明备份在哪，重新存过就不再提示', async () => {
  // 断电留下的全 0 文件；结构对不上的也算坏
  const zero = Buffer.alloc(800)
  await put('frp/config.json', zero)
  await put('app-proxy/config.json', '{"programs":"不是数组","note":"原来的内容"}')
  await put('baidu-pan/state.json', zero)

  const first = [await frpState.overview(), await appProxyState.overview(), await panState.overview()]
  for (const o of first) assert.match(o.configNotice, /配置文件坏了，已备份到 .*broken-\d+/)
  // 从空的开始，frp 照第一次打开那样带一条远程桌面
  assert.equal((await frp.loadConfig()).mappings[0]?.id, 'rdp')
  assert.equal((await backups()).length, 3)

  await frp.patchConfig((c) => (c.host = '203.0.113.9'))
  await appProxy.patchConfig((c) => (c.blockOthers = false))
  await pan.savePanState()
  const next = [await frpState.overview(), await appProxyState.overview(), await panState.overview()]
  assert.deepEqual(
    next.map((o) => o.configNotice),
    ['', '', ''],
  )
  // 存新的没有动到备份
  const kept = await Promise.all((await backups()).map((f) => readFile(path.join(data, 'broken', f))))
  assert.equal(kept.filter((b) => b.equals(zero)).length, 2)
  assert.equal(kept.filter((b) => b.includes('原来的内容')).length, 1)
})

test('frp 配置：记指纹、记部署和网页保存撞在一起，一处都不丢', async () => {
  await frp.patchConfig((c) => Object.assign(c, { host: '203.0.113.9', hostKey: '', deployed: {} }))
  const page = FrpConfig.parse({ host: '203.0.113.9', bindPort: 7100 })
  await Promise.all([
    frp.patchConfig((c) => (c.hostKey = 'SHA256:abc')),
    frp.patchConfig((c) => (c.deployed = { version: '0.72.0', arch: 'x86_64', os: 'x', at: 1 })),
    frp.applySave({ config: page }),
  ])
  const c = await frp.loadConfig()
  assert.deepEqual([c.hostKey, c.deployed.version, c.bindPort], ['SHA256:abc', '0.72.0', 7100])
  const disk = JSON.parse(await readFile(path.join(data, 'frp/config.json'), 'utf8'))
  assert.deepEqual([disk.hostKey, disk.bindPort], ['SHA256:abc', 7100])
})
