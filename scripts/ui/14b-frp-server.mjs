/**
 * 界面检查分片：小工具「远程桌面（frp）」连一台假云服务器（ssh2 自带的服务端，按命令回写好的话，不跑真命令）
 *
 * 走一遍出问题时的路，每一条以前都是「看着没事」或者「只能重启面板」：
 * - 配置文件坏了：页面最上面写明备份在哪，重新保存后提示消失
 * - 重启 frps 没起来：要报错、带上服务日志，不能弹「frps 已重启」
 * - 部署时服务器不回话：能点「取消」，马上可以再点部署；侧栏「后台任务」里也看得到、取消得掉
 * - 第一次启动要下载 frpc：看得到百分比，点「停止」马上停
 */
import { createServer } from 'node:http'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import ssh2 from 'ssh2'
import { newKeyPair } from '../../server/tools/frp/keygen.ts'
import { runRealShard } from './harness.mjs'

const PASSWORD = 'your-password-1'

/** 假云服务器：root 登录；hang 时查系统的命令不回话 */
async function fakeSshServer() {
  const it = { hang: false, port: 0, close: () => {} }
  const { private: key } = await newKeyPair()
  const reply = (cmd, script) => {
    if (cmd === 'id -u') return ['0']
    if (cmd.startsWith('uname')) return it.hang ? null : ['Linux x86_64\nsystemd\n-\nDebian']
    // 重启：systemctl 说好了，其实进程起来就退
    if (script.includes('systemctl restart'))
      return ['AGENT_PANEL_STATE activating\nlisten tcp: address already in use', 4]
    return [
      'BIN=1\nVER=0.72.0\nACTIVE=active\nENABLED=enabled\nLISTEN=1\nUNAME=x86_64\nOS=Debian\nAGENT_PANEL_CONF\nAGENT_PANEL_LOG',
    ]
  }
  const conns = new Set()
  const server = new ssh2.Server({ hostKeys: [key] }, (c) => {
    conns.add(c)
    c.on('error', () => {})
    c.on('close', () => conns.delete(c))
    c.on('authentication', (a) =>
      a.method === 'password' && a.password === PASSWORD ? a.accept() : a.reject(['password']),
    )
    c.on('session', (accept) =>
      accept().on('exec', (ok, _no, info) => {
        const s = ok()
        let script = ''
        s.on('data', (b) => (script += b))
        s.on('end', () => {
          const r = reply(info.command, script)
          if (!r) return
          s.write(r[0] + '\n')
          s.exit(r[1] ?? 0)
          s.end()
        })
      }),
    )
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  it.port = server.address().port
  it.close = () => {
    for (const c of conns) c.end()
    server.close()
  }
  return it
}

/** 假的下载来源：先给四成就停住，像网络很慢 */
async function slowMirror() {
  const size = 200_000
  const server = createServer((req, res) => {
    res.writeHead(200, { 'Content-Length': size })
    if (req.headers.range) return res.end(Buffer.alloc(size))
    res.write(Buffer.alloc(size * 0.4))
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return {
    prefix: `http://127.0.0.1:${server.address().port}/`,
    close: () => (server.closeAllConnections(), server.close()),
  }
}

await runRealShard(
  import.meta.filename,
  async ({ base, page, check, errors, settle, api }) => {
    const cloud = await fakeSshServer()
    const mirror = await slowMirror()
    try {
      const now = () => api.call('GET', '/tools/frp')
      const p = await page({ width: 1680, height: 1050 })
      await p.goto(base + '#/tools/frp')
      await p.locator('[data-frp-tool]').waitFor({ timeout: 20000 })
      await settle(p)

      // 坏文件挪去备份，页面说明在哪；原文件的内容一个字节都不丢
      const notice = p.locator('[data-tool-notice]')
      if (!(await notice.innerText().catch(() => '')).includes('broken')) errors.push('frp：配置坏了没写备份在哪')
      const kept = await readdir(path.join(api.dataDir, 'broken')).catch(() => [])
      // 旁边那个 .broken.json 写的是原来在哪、为什么坏
      const file = kept.find((f) => f.startsWith('config.json.broken-') && !f.endsWith('.broken.json'))
      if (!file || (await readFile(path.join(api.dataDir, 'broken', file), 'utf8')) !== '{"host":"1.2.3.4"')
        errors.push(`frp：坏掉的配置没有原样备份（broken/ 里是 ${kept.join('、') || '空的'}）`)
      await check(p, 'frp-配置坏了')

      const server = p.locator('[data-frp-server]')
      await server.getByRole('radio', { name: '其他 Linux 服务器' }).click()
      await server.getByRole('textbox', { name: '公网 IP 或域名' }).fill('127.0.0.1')
      await server.getByRole('textbox', { name: 'SSH 端口' }).fill(String(cloud.port))
      await p.locator('[data-unsaved-bar]').getByRole('button', { name: '保存' }).click()
      await p.locator('[data-unsaved-bar]').waitFor({ state: 'detached' })
      await notice
        .waitFor({ state: 'detached', timeout: 5000 })
        .catch(() => errors.push('frp：重新保存后还提示配置坏了'))

      // 重启没起来：报错带日志，不弹成功
      const frps = p.locator('[data-frp-frps]')
      const toast = (type) => p.locator(`[data-sonner-toast][data-type="${type}"]`)
      await server.getByRole('textbox', { name: '服务器 SSH 密码' }).fill(PASSWORD)
      await frps.getByRole('button', { name: '刷新 frps 状态' }).click()
      await frps.locator('[data-frps-state="运行中"]').waitFor({ timeout: 20000 })
      await frps.getByRole('button', { name: '重启' }).click()
      await toast('error').filter({ hasText: 'address already in use' }).waitFor({ timeout: 20000 })
      if (await toast('success').filter({ hasText: '已重启' }).count()) errors.push('frp：重启没起来还说已重启')
      await check(p, 'frp-重启失败', ['重启 frps 没有成功，服务器上现在是 activating'])
      // 这个 400 是预期的
      for (let i = errors.length - 1; i >= 0; i--) if (errors[i].includes('tools/frp/frps/action')) errors.splice(i, 1)

      // 部署卡住：取消后作业停下，按钮马上能再点
      cloud.hang = true
      const deploy = frps.locator('[data-frp-deploy]')
      const cancel = p.locator('[data-frp-job] [data-tool-steps-cancel]')
      for (let i = 0; i < 2; i++) {
        await deploy.click()
        await p.locator('[data-frp-job="deploy"] [data-step="connect"][data-state="run"]').waitFor()
        if (!(await deploy.isDisabled())) errors.push('frp：正在部署时还能再点部署')
        // 第一次在工具页取消，第二次从侧栏的「后台任务」取消，两处都要真的停
        if (!i) {
          await check(p, 'frp-部署卡住', ['把 frps 部署到服务器'])
          await cancel.click()
        } else {
          await p.getByRole('button', { name: /把 frps 部署到服务器/ }).click()
          const jobs = p.getByRole('dialog')
          await check(p, 'frp-部署在后台任务里', ['后台任务', 'SSH 登录服务器', '去工具页'])
          await jobs.getByRole('button', { name: '取消', exact: true }).click()
          await jobs.getByText('已取消').first().waitFor()
          await p.keyboard.press('Escape')
        }
        await cancel.waitFor({ state: 'detached', timeout: 5000 })
        const { job } = await now()
        if (job.running || job.error !== '已取消') errors.push(`frp：取消后作业是 ${JSON.stringify(job)}`)
      }
      await check(p, 'frp-取消部署', ['没有完成', '已取消'])
      await p.locator('[data-frp-job]').getByRole('button', { name: '收起' }).click()
      await p.locator('[data-frp-job]').waitFor({ state: 'detached' })

      // 第一次启动：下载有百分比，点停止马上停（来源换成本机这一个，不去 GitHub）
      const settings = await api.call('GET', '/settings')
      const { resolveSources, toSettingList } = await import('../../shared/github-sources/registry.ts')
      const off = toSettingList(resolveSources([]).map((s) => ({ ...s, enabled: false })))
      await api.call('PUT', '/settings', {
        ...settings,
        githubSources: [{ id: 'mirror', enabled: true, prefix: mirror.prefix }, ...off],
      })
      const mine = p.locator('[data-frp-status]')
      await mine.locator('[data-frp-client="missing"]').click()
      await check(p, 'frp-下载frpc', ['正在下载 40%', '下好会自动连上'])
      if (!(await mine.getByRole('progressbar', { name: '下载 frpc' }).count()))
        errors.push('frp：下载 frpc 没有进度条')
      await mine.getByRole('button', { name: '停止' }).click()
      await mine.locator('[data-frp-client="missing"]:enabled').waitFor({ timeout: 5000 })
      const { frpc } = await now()
      if (frpc.state !== 'off' || frpc.percent !== undefined) errors.push(`frp：停止下载后 frpc 是 ${frpc.state}`)
      await check(p, 'frp-停止下载', ['没有运行'])

      // 密码不进页面推送、也不进日志
      const logs = await readdir(path.join(api.dataDir, 'logs')).catch(() => [])
      for (const f of logs)
        if ((await readFile(path.join(api.dataDir, 'logs', f), 'utf8').catch(() => '')).includes(PASSWORD))
          errors.push(`frp：日志 ${f} 里有服务器密码`)
      if (JSON.stringify(await now()).includes(PASSWORD)) errors.push('frp：页面数据里有服务器密码')
    } finally {
      cloud.close()
      mirror.close()
    }
  },
  {
    // 写到一半断电的样子：少了结尾的括号
    beforeStart: async ({ dataDir }) => {
      await mkdir(path.join(dataDir, 'frp'), { recursive: true })
      await writeFile(path.join(dataDir, 'frp/config.json'), '{"host":"1.2.3.4"')
    },
  },
)
