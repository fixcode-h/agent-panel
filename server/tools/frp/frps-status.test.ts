/** 重启 / 停止 / 启动服务器上的 frps：没做成就要报错，还要带上服务器自己的日志 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setLang } from '../../../shared/i18n.ts'
import { fakeServer, type FakeServer } from './ssh-test-kit.ts'

const data = await mkdtemp(path.join(os.tmpdir(), 'agent-panel-frps-'))
process.env.AGENT_PANEL_DATA = data
const { frpsAction } = await import('./frps-status.ts')
const { overview } = await import('./state.ts')
const { patchConfig } = await import('./store.ts')
setLang('zh') // 断言对的是中文原文；服务端模块加载时会按系统语言设一次，所以放在引入之后

const skip = process.platform === 'win32'
const PW = 'your-password'
let s: FakeServer

/** 假 systemctl：做动作时照 code 文件里的数退出；is-active 照 state 文件回 */
const set = async (code: number, state: string) => {
  await writeFile(path.join(s.dir, 'code'), String(code))
  await writeFile(path.join(s.dir, 'state'), state)
}

before(async () => {
  if (skip) return
  s = await fakeServer({ password: PW, user: 'password' })
  await s.bin(
    'systemctl',
    `#!/bin/bash
case "$1" in
  restart|stop|start) c=$(cat "$FAKE_DIR/code"); [ $c = 0 ] || echo "Failed to $1 $2: Unit $2 not found."; exit $c ;;
  is-active) cat "$FAKE_DIR/state"; echo ;;
esac
`,
  )
  await s.bin('journalctl', '#!/bin/bash\necho "listen tcp 0.0.0.0:7000: bind: address already in use"\n')
  await s.bin('sleep', '#!/bin/bash\n')
  await patchConfig((c) => {
    c.host = '127.0.0.1'
    c.sshPort = s.port
    c.sshUser = 'ecs-user'
  })
})
after(async () => {
  await s?.close()
  await rm(data, { recursive: true, force: true })
})

test('frps 重启、停止、启动成功：查一遍新状态回来', { skip }, async () => {
  await set(0, 'active')
  assert.equal((await frpsAction('restart', PW)).error, '')
  // 停的时候被强杀的服务 systemd 记成 failed，也是停了
  await set(0, 'failed')
  assert.equal((await frpsAction('stop', PW)).error, '')
})

test('frps 重启报错、没有真的起来、停不下来：都要抛错，带上服务器的说法和日志', { skip }, async () => {
  // systemctl 自己就失败
  await set(5, 'inactive')
  await assert.rejects(frpsAction('restart', PW), /重启 frps .*inactive[\s\S]*Unit agent-panel-frps not found/)
  // systemctl 说成了，但端口被占、配置写错，frps 一起来就退：systemd 正在反复拉它
  await set(0, 'activating')
  const before = Date.now()
  await assert.rejects(frpsAction('start', PW), /启动 frps .*activating[\s\S]*address already in use/)
  // 报错的同时状态卡片也要换成新查到的
  assert.ok(((await overview()).frps?.checkedAt ?? 0) >= before)
  await set(0, 'active')
  await assert.rejects(frpsAction('stop', PW), /停止 frps .*active/)
})
