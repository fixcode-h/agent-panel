/** 登录服务器这一层：连本机的假服务器（ssh-test-kit.ts），命令由真 bash 跑 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import net, { type AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import ssh2 from 'ssh2'
import { setLang } from '../../../shared/i18n.ts'
import { FrpConfig } from '../../../shared/tools/frp/schema.ts'
import { newKeyPair } from './keygen.ts'
import { fakeServer, type FakeServer } from './ssh-test-kit.ts'

const data = await mkdtemp(path.join(os.tmpdir(), 'agent-panel-frp-ssh-'))
process.env.AGENT_PANEL_DATA = data
const { connectSsh, installPanelKey, resolveAuth, run, runAsRoot, upload } = await import('./ssh.ts')
const { putSecret, secret, secretFlags } = await import('./store.ts')
setLang('zh') // 断言对的是中文原文；服务端模块加载时会按系统语言设一次，所以放在引入之后
after(() => rm(data, { recursive: true, force: true }))

// 命令要在本机的 bash 里跑
const skip = process.platform === 'win32'
/** 带分号：被当成命令时会拆成两条各执行一次；第二条真的会留下一个文件 */
const PW = 'S3cret;touch leaked-by-password'

const open = (s: Pick<FakeServer, 'port'>, password = PW, keepaliveMs?: number) =>
  connectSsh(
    FrpConfig.parse({ host: '127.0.0.1', sshPort: s.port, sshUser: 'ecs-user' }),
    { password, privateKey: '' },
    { keepaliveMs },
  )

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

/** 夹在中间转一层：rate 限上行每秒多少字节；冻住以后两头都收不到东西、连接也不断 */
async function relay(port: number, rate = Infinity) {
  const socks: net.Socket[] = []
  let frozen = false
  const server = net.createServer((a) => {
    const b = net.connect(port, '127.0.0.1')
    socks.push(a, b)
    for (const x of [a, b]) x.on('error', () => {})
    a.on('data', (d) => {
      if (frozen) return
      b.write(d)
      if (rate === Infinity) return
      a.pause()
      setTimeout(() => a.resume(), (d.length / rate) * 1000)
    })
    b.on('data', (d) => !frozen && a.write(d))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return {
    port: (server.address() as AddressInfo).port,
    freeze: () => (frozen = true),
    close: () => {
      for (const x of socks) x.destroy()
      server.close()
    },
  }
}

test('服务器没了声息（断电、断网，本机收不到通知）：几次问话没回应就断开', { skip, timeout: 20_000 }, async () => {
  const s = await fakeServer({ password: PW, user: 'root' })
  const mid = await relay(s.port)
  try {
    const conn = await open(mid, PW, 100)
    mid.freeze()
    await assert.rejects(run(conn, 'echo 有人吗'), /没有回应/)
  } finally {
    mid.close()
    await s.close()
  }
})

test('上传很慢、但一直在传：问话排在数据后面回得晚，不能当成没回应断开', { skip, timeout: 20_000 }, async () => {
  const s = await fakeServer({ password: PW, user: 'root' })
  // 0.8 秒没回应就断开；每秒 1 MB，一次排进去 2 MB 的话问话要两秒才轮得到
  const mid = await relay(s.port, 1_000_000)
  try {
    const conn = await open(mid, PW, 200)
    const file = path.join(data, 'frps')
    await writeFile(file, Buffer.alloc(2_500_000, 'frps'))
    await upload(conn, file, '/tmp/frps')
    assert.equal(s.files.get('/tmp/frps')?.length, 2_500_000)
    conn.client.end()
  } finally {
    mid.close()
    await s.close()
  }
})

test('装面板密钥：公钥写进服务器、私钥存在本机读得回来，再装一次用同一把', { skip }, async () => {
  const s = await fakeServer({ password: PW, user: 'root' })
  try {
    const conn = await open(s)
    for (let i = 0; i < 2; i++) await installPanelKey(conn)
    const lines = (await readFile(path.join(s.dir, '.ssh/authorized_keys'), 'utf8')).trim().split('\n')
    const key = ssh2.utils.parseKey(await secret('sshPrivateKey'))
    assert.ok(!(key instanceof Error))
    assert.deepEqual(lines, [`ssh-ed25519 ${key.getPublicSSH().toString('base64')} agent-panel-frp`])
    conn.client.end()
  } finally {
    await s.close()
  }
})

test('生成的密钥读不回来就换一把：ssh2 偶尔写出自己也读不了的密钥', async (t) => {
  const make = ssh2.utils.generateKeyPairSync
  let n = 0
  t.mock.method(ssh2.utils, 'generateKeyPairSync', (...a: Parameters<typeof make>) =>
    n++ ? make(...a) : { private: 'your-private-key', public: '' },
  )
  const { private: key } = await newKeyPair('备注')
  assert.equal(n, 2)
  assert.ok(!(ssh2.utils.parseKey(key) instanceof Error))
})

test('存着的面板密钥是坏的就当没有：说清要重新部署；给了密码登得上，再装换成一把好的', { skip }, async () => {
  const s = await fakeServer({ password: PW, user: 'root' })
  try {
    // 照旧版那样生成，直到碰上一把 ssh2 自己都读不了的（约三百把里有一把）
    let bad = ''
    do bad = ssh2.utils.generateKeyPairSync('ed25519').private
    while (!(ssh2.utils.parseKey(bad) instanceof Error))
    await putSecret('sshPrivateKey', bad)
    const c = FrpConfig.parse({ host: '127.0.0.1', sshPort: s.port, sshUser: 'root', auth: 'panelKey' })
    const flags = await secretFlags()
    assert.deepEqual([flags.panelKey, flags.panelKeyBad], [false, true])
    await assert.rejects(resolveAuth(c, ''), /面板密钥是坏的.*输入一次服务器密码重新部署/)
    const auth = await resolveAuth(c, PW)
    assert.equal(auth.privateKey, '')
    const conn = await connectSsh(c, auth)
    await installPanelKey(conn)
    conn.client.end()
    const now = await secretFlags()
    assert.deepEqual([now.panelKey, now.panelKeyBad], [true, false])
    assert.ok(!(ssh2.utils.parseKey((await resolveAuth(c, '')).privateKey) instanceof Error))
  } finally {
    await s.close()
  }
})
