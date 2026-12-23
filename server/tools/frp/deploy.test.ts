/** 部署 / 同步作业：连本机的假服务器（ssh-test-kit.ts），测卡住时取消得掉、放得开 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setLang } from '../../../shared/i18n.ts'
import { fakeServer } from './ssh-test-kit.ts'

const data = await mkdtemp(path.join(os.tmpdir(), 'agent-panel-frp-deploy-'))
process.env.AGENT_PANEL_DATA = data
const { deployOrSync } = await import('./deploy.ts')
const { binPath } = await import('./packages.ts')
const { currentJob } = await import('./state.ts')
const { cancelJob, listJobs } = await import('../../jobs/registry.ts')
const { patchConfig } = await import('./store.ts')
setLang('zh') // 断言对的是中文原文；服务端模块加载时会按系统语言设一次，所以放在引入之后
after(() => rm(data, { recursive: true, force: true }))

const PW = 'S3cret-9527'

test(
  '部署登记成后台作业：从侧栏取消真的断开服务器，马上能开下一个；装到一半取消会说脚本可能还在跑',
  {
    // 只支持部署到 Linux，测试里本机当服务器用
    skip: process.platform !== 'linux',
    timeout: 30_000,
  },
  async () => {
    const s = await fakeServer({ password: PW, user: 'root' })
    const seen = async (re: RegExp) => {
      while (!s.commands.some((x) => re.test(x))) await new Promise((r) => setTimeout(r, 20))
    }
    const states = () => currentJob()?.steps.map((x) => x.state)
    const bg = () => listJobs().at(-1)!
    try {
      await patchConfig((c) => Object.assign(c, { host: '127.0.0.1', sshPort: s.port }))
      s.hang = /uname/
      deployOrSync('deploy', PW)
      await seen(/uname/)
      assert.throws(() => deployOrSync('sync', PW), /上一个部署 \/ 同步还没做完/)
      const at = bg()
      assert.deepEqual(
        [at.title, at.tool, at.status, at.phase, at.cancelable],
        ['把 frps 部署到服务器', 'frp', 'running', 'SSH 登录服务器', true],
      )
      assert.equal(s.online(), 1)
      assert.deepEqual(await cancelJob(at.id), { ok: true, info: '' })
      assert.deepEqual([at.status, at.info], ['canceled', '已取消'])
      while (s.online()) await new Promise((r) => setTimeout(r, 20))
      assert.equal(currentJob()?.running, false)
      assert.equal(currentJob()?.error, '已取消')
      assert.deepEqual(states(), ['fail', 'skip', 'skip', 'skip', 'skip', 'skip'])

      // 本机已经有 frps：上传完停在安装那一步（安装脚本不能真的在本机跑）
      const program = Buffer.alloc(300_000, 'frps')
      const file = binPath('frps', 'linux', process.arch)
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, program)
      await s.bin('systemctl', '#!/bin/bash\n')
      await s.bin('uname', `#!/bin/bash\necho Linux ${process.arch}\n`)
      s.hang = /^bash -s$/
      deployOrSync('deploy', PW)
      await seen(/^bash -s$/)
      const [[remote, got]] = s.files
      assert.match(remote, /^\/tmp\/agent-panel-frps-/)
      assert.ok(got.equals(program))
      await cancelJob(bg().id)
      assert.match(currentJob()?.error ?? '', /已取消。安装脚本已经交给服务器/)
      assert.deepEqual(states(), ['ok', 'ok', 'ok', 'fail', 'skip', 'skip'])
    } finally {
      await s.close()
    }
  },
)
