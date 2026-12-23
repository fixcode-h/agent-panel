/** 登录服务器这一层：连本机的假服务器（ssh-test-kit.ts），命令由真 bash 跑 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import net, { type AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setLang } from '../../../shared/i18n.ts'
import { FrpConfig } from '../../../shared/tools/frp/schema.ts'
import { fakeServer, type FakeServer } from './ssh-test-kit.ts'

const data = await mkdtemp(path.join(os.tmpdir(), 'agent-panel-frp-ssh-'))
process.env.AGENT_PANEL_DATA = data
const { connectSsh, run, runAsRoot } = await import('./ssh.ts')
setLang('zh') // 断言对的是中文原文；服务端模块加载时会按系统语言设一次，所以放在引入之后
after(() => rm(data, { recursive: true, force: true }))

// 命令要在本机的 bash 里跑
const skip = process.platform === 'win32'
/** 带分号：被当成命令时会拆成两条各执行一次；第二条真的会留下一个文件 */
const PW = 'S3cret;touch leaked-by-password'

const open = (s: FakeServer, password = PW) =>
  connectSsh(FrpConfig.parse({ host: '127.0.0.1', sshPort: s.port, sshUser: 'ecs-user' }), { password, privateKey: '' })

for (const user of ['root', 'free', 'password'] as const)
  test(
    `管理员脚本（${user}）：同一连接连跑两次都照跑，密码不会被当成命令执行，也不出现在输出里`,
    { skip },
    async () => {
      const s = await fakeServer({ password: PW, user })
      try {
        const conn = await open(s)
        // 第二次：要密码的 sudo 这时已经有凭据缓存，不再读密码
        for (let i = 0; i < 2; i++) {
          const r = await runAsRoot(conn, 'echo 开始安装\nexit 7')
          assert.deepEqual(r, { code: 7, out: '开始安装\n' })
        }
        assert.equal(existsSync(path.join(s.dir, 'leaked-by-password')), false)
        conn.client.end()
      } finally {
        await s.close()
      }
    },
  )

test('免密 sudo 不要求输密码；要密码的没给就说清楚', { skip }, async () => {
  for (const [user, ok] of [
    ['free', true],
    ['password', false],
  ] as const) {
    const s = await fakeServer({ password: PW, user })
    try {
      const conn = await open(s)
      // 用面板密钥登录时手里没有密码
      conn.password = ''
      const run = async () => (await runAsRoot(conn, 'echo ok')).out
      if (ok) assert.equal(await run(), 'ok\n')
      else await assert.rejects(run(), /请输入一次密码/)
      conn.client.end()
    } finally {
      await s.close()
    }
  }
})

test('输出里出现密码就遮掉：分几段到、正好在截断处的也遮得住', { skip }, async () => {
  const s = await fakeServer({ password: PW, user: 'root' })
  try {
    const conn = await open(s)
    const half = PW.slice(0, 9)
    const r = await runAsRoot(conn, `printf '前面 %s' '${half}'; sleep 0.2; printf '%s 后面' '${PW.slice(9)}'`)
    assert.equal(r.out, '前面 *** 后面')
    // 只留最后几个字时先遮再截，不会剩下半截密码
    const cut = await runAsRoot(conn, `printf '%s 后面' '${PW}'`, { keep: 8 })
    assert.equal(cut.out, '*** 后面')
    conn.client.end()
  } finally {
    await s.close()
  }
})

test('命令过了时限没回来就断开、报清楚，不会一直等', { skip, timeout: 20_000 }, async () => {
  const s = await fakeServer({ password: PW, user: 'root' })
  try {
    const conn = await open(s)
    s.hang = /卡住/
    await assert.rejects(run(conn, 'echo 卡住', { timeoutMs: 300 }), /没有做完这一步/)
    // 连接已经断了，后面的步骤马上失败，不再各等一遍
    await assert.rejects(run(conn, 'echo 后面的步骤'), /没有做完这一步/)
  } finally {
    await s.close()
  }
})

test('服务器没了声息（断电、断网，本机收不到通知）：几次问话没回应就断开', { skip, timeout: 20_000 }, async () => {
  const s = await fakeServer({ password: PW, user: 'root' })
  const socks: net.Socket[] = []
  // 夹一层转发，冻住以后两头都收不到东西、连接也不断
  const proxy = net.createServer((a) => {
    const b = net.connect(s.port, '127.0.0.1')
    socks.push(a, b)
    for (const x of [a, b]) x.on('error', () => {})
    a.pipe(b).pipe(a)
  })
  await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r))
  try {
    const c = FrpConfig.parse({ host: '127.0.0.1', sshPort: (proxy.address() as AddressInfo).port, sshUser: 'u' })
    const conn = await connectSsh(c, { password: PW, privateKey: '' }, { keepaliveMs: 100 })
    const [a, b] = socks
    a.unpipe(b)
    b.unpipe(a)
    await assert.rejects(run(conn, 'echo 有人吗'), /没有回应/)
  } finally {
    for (const x of socks) x.destroy()
    proxy.close()
    await s.close()
  }
})
