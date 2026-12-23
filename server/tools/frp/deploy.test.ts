/** 部署 / 同步作业：连本机的假服务器（ssh-test-kit.ts），测卡住时取消得掉、放得开 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setLang } from '../../../shared/i18n.ts'
import { FRP_VERSION, REMOTE_DIR } from '../../../shared/tools/frp/config.ts'
import { fakeServer } from './ssh-test-kit.ts'

const data = await mkdtemp(path.join(os.tmpdir(), 'agent-panel-frp-deploy-'))
process.env.AGENT_PANEL_DATA = data
const { deployOrSync } = await import('./deploy.ts')
const { cancelJob, currentJob } = await import('./state.ts')
const { patchConfig } = await import('./store.ts')
setLang('zh') // 断言对的是中文原文；服务端模块加载时会按系统语言设一次，所以放在引入之后
after(() => rm(data, { recursive: true, force: true }))

const PW = 'S3cret-9527'

test(
  '服务器不回话时作业取消得掉，马上能开下一个；装到一半取消会说脚本可能还在跑',
  {
    skip: process.platform === 'win32',
    timeout: 30_000,
  },
  async () => {
    const s = await fakeServer({ password: PW, user: 'root' })
    const seen = async (re: RegExp) => {
      while (!s.commands.some((x) => re.test(x))) await new Promise((r) => setTimeout(r, 20))
    }
    const states = () => currentJob()?.steps.map((x) => x.state)
    try {
      await patchConfig((c) => Object.assign(c, { host: '127.0.0.1', sshPort: s.port }))
      s.hang = /uname/
      deployOrSync('deploy', PW)
      await seen(/uname/)
      assert.throws(() => deployOrSync('sync', PW), /busy/)
      await cancelJob()
      assert.equal(currentJob()?.running, false)
      assert.equal(currentJob()?.error, '已取消')
      assert.deepEqual(states(), ['fail', 'skip', 'skip', 'skip', 'skip', 'skip'])

      // 服务器上版本一致：不用上传，直接到安装那一步
      await s.bin('systemctl', '#!/bin/bash\n')
      await s.bin('cat', `#!/bin/bash\n[ "$1" = ${REMOTE_DIR}/version ] && echo ${FRP_VERSION}\n`)
      s.hang = /^bash -s$/
      deployOrSync('sync', PW)
      await seen(/^bash -s$/)
      await cancelJob()
      assert.match(currentJob()?.error ?? '', /已取消。安装脚本已经交给服务器/)
      assert.deepEqual(states(), ['ok', 'skip', 'skip', 'fail', 'skip', 'skip', 'skip'])
    } finally {
      await s.close()
    }
  },
)
