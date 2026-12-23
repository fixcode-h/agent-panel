/** 本机 frpc 第一次启动要先下载：下载源换成本机的假服务，包里是假的 frpc */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setLang } from '../../../shared/i18n.ts'
import { resolveSources, toSettingList } from '../../../shared/github-sources/registry.ts'
import { FRP_SHA256, frpAsset } from '../../../shared/tools/frp/config.ts'

const data = await mkdtemp(path.join(os.tmpdir(), 'agent-panel-frpc-'))
process.env.AGENT_PANEL_DATA = data
const { autoStartFrpc, keepFrpcOverRestart, restartFrpc, stopFrpc } = await import('./frpc.ts')
const { listJobs } = await import('../../jobs/registry.ts')
const { binPath } = await import('./packages.ts')
const { overview } = await import('./state.ts')
const { patchConfig } = await import('./store.ts')
const { saveSettings, getSettings } = await import('../../settings.ts')
after(() => rm(data, { recursive: true, force: true }))

const until = async (ok: () => boolean | Promise<boolean>) => {
  while (!(await ok())) await new Promise((r) => setTimeout(r, 20))
}

test(
  '第一次启动：下载时有百分比、点停止马上停；再启动能接着下完并连上',
  {
    skip: process.platform === 'win32',
    timeout: 30_000,
  },
  async () => {
    const asset = frpAsset(process.platform, process.arch)!
    const src = path.join(data, 'src', asset.dir)
    await mkdir(src, { recursive: true })
    for (const n of ['frpc', 'frps']) {
      await writeFile(path.join(src, n), '#!/bin/bash\necho "login to server success"\nexec sleep 60\n')
      await chmod(path.join(src, n), 0o755)
    }
    execFileSync('tar', ['-czf', path.join(data, asset.name), '-C', path.dirname(src), asset.dir])
    const pkg = await readFile(path.join(data, asset.name))
    const official = FRP_SHA256[asset.name]
    FRP_SHA256[asset.name] = createHash('sha256').update(pkg).digest('hex')
    let hold = true
    const server = createServer((req, res) => {
      res.writeHead(200, { 'Content-Length': pkg.length })
      // 探测大小的请求照常回；取内容的先给一半就停住
      if (!hold || req.headers.range) return res.end(pkg)
      res.write(pkg.subarray(0, pkg.length / 2))
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    try {
      // 只留本机这一个来源，不去碰真的 GitHub
      const off = toSettingList(resolveSources([]).map((s) => ({ ...s, enabled: false })))
      const prefix = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
      await saveSettings({ ...(await getSettings()), githubSources: [{ id: 'mirror', enabled: true, prefix }, ...off] })
      setLang('zh') // 断言对的是中文原文；存设置时会按设置里的语言再设一次，所以放在后面
      await patchConfig((c) => (c.host = '127.0.0.1'))

      void restartFrpc()
      await until(async () => (await overview()).frpc.percent! > 0)
      assert.equal((await overview()).frpc.state, 'starting')
      const bg = listJobs().at(-1)!
      assert.deepEqual([bg.title, bg.tool, bg.status, bg.cancelable], ['下载 frpc', 'frp', 'running', true])
      await stopFrpc()
      while (bg.status === 'running') await new Promise((r) => setTimeout(r, 20))
      assert.equal(bg.status, 'canceled')
      const o = await overview()
      assert.deepEqual([o.frpc.state, o.frpc.error, o.frpc.percent], ['off', '', undefined])

      hold = false
      await restartFrpc()
      await until(async () => (await overview()).frpc.state === 'running')
      // 一个包里的两个都留下，部署时不用再下一次
      assert.ok(existsSync(binPath('frps', process.platform, process.arch)))
    } finally {
      await stopFrpc()
      FRP_SHA256[asset.name] = official
      server.closeAllConnections()
      server.close()
    }
  },
)

test(
  '面板自己重启：之前连着的接回去一次；没开着、普通关掉再开、标记过期的都不连',
  { skip: process.platform === 'win32', timeout: 30_000 },
  async () => {
    const bin = binPath('frpc', process.platform, process.arch)
    await mkdir(path.dirname(bin), { recursive: true })
    await writeFile(bin, '#!/bin/bash\necho "login to server success"\nexec sleep 60\n')
    await chmod(bin, 0o755)
    await patchConfig((c) => (c.host = '127.0.0.1'))
    const mark = path.join(data, 'frp', 'resume-after-restart.json')
    const state = async () => (await overview()).frpc.state
    const connect = async () => {
      await restartFrpc()
      await until(async () => (await state()) === 'running')
    }
    /** 新进程起来：旧进程里的 frpc 已经跟着没了 */
    const boot = async () => {
      await stopFrpc()
      await autoStartFrpc()
      await new Promise((r) => setTimeout(r, 300))
      return state()
    }
    try {
      await connect()
      await keepFrpcOverRestart()
      assert.ok(existsSync(mark))
      assert.equal(await boot(), 'running', '连着 → 面板自己重启 → 接回去')
      assert.ok(!existsSync(mark), '标记用过就删')

      assert.equal(await boot(), 'off', '连着 → 普通关掉再开 → 不连')

      await keepFrpcOverRestart()
      assert.ok(!existsSync(mark))
      assert.equal(await boot(), 'off', '没连 → 面板自己重启 → 不连')

      await connect()
      await keepFrpcOverRestart()
      await writeFile(mark, JSON.stringify({ at: Date.now() - 16 * 60_000 }))
      assert.equal(await boot(), 'off', '标记过期 → 不连')
      assert.ok(!existsSync(mark))
    } finally {
      await stopFrpc()
    }
  },
)
