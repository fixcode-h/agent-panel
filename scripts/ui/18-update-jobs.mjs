/**
 * 界面检查分片：有后台任务在跑时更新面板，连真服务端；更新包用端到端测试那套假的发布列表，不真的重启（AGENT_PANEL_NO_RESTART）。
 *
 * 以前更新只看有没有对话在跑：下着的文件、部署到一半的服务器直接断掉，用户不知道。走一遍：
 * 点更新 → 确认框里列着正在跑的 → 下载完等着、程序文件没动 → 强制更新 → 作业停下、程序换掉 → 退回时也先列出来
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import path from 'node:path'
import { runRealShard } from './harness.mjs'

/** 假镜像：只发一半就停着，下载一直在跑 */
const mirror = createServer((req, res) => {
  res.writeHead(200, { 'content-length': '400000' })
  if (req.method === 'HEAD') return void res.end()
  res.write(Buffer.alloc(100_000, 'x'))
})
await new Promise((ok) => mirror.listen(0, '127.0.0.1', ok))
const prefix = `http://127.0.0.1:${mirror.address().port}/`

try {
  await runRealShard(import.meta.filename, async ({ base, page, check, errors, settle, api }) => {
    await api.call('PUT', '/settings', {
      githubSources: [
        { id: 'mirror', enabled: true, prefix },
        ...['origin', 'api', 'web', 'jsdelivr'].map((id) => ({ id, enabled: false })),
        { id: 'mirror', enabled: false, prefix: 'https://v6.gh-proxy.org/' },
      ],
    })
    const download = (name) =>
      api.call('POST', '/tools/gh-download', {
        url: `https://github.com/owner/repo/releases/download/v1.0/${name}`,
        dir: path.join(api.dataDir, 'dl'),
        source: 'auto',
      })
    const program = () => readFileSync(path.join(api.appDir, 'server.mjs'), 'utf8')
    const jobs = async () => (await api.call('GET', '/bg-jobs')).jobs.map((j) => `${j.title} ${j.status}`)

    const p = await page({ width: 1440, height: 900 })
    p.setDefaultTimeout(10000)
    // 设置本身也是弹窗：按标题认确认框
    const dialog = p.getByRole('dialog', { name: /^(更新到|强制更新|回到)/ })
    const list = dialog.locator('[data-running-jobs]')
    const open = async () => {
      await p.goto(base)
      await p.getByRole('button', { name: '设置', exact: true }).first().click()
      await p.getByRole('button', { name: '版本更新', exact: true }).click()
      await p.getByRole('button', { name: '检查更新', exact: true }).click()
      await p.getByText('v0.11.9-dev').first().waitFor()
    }
    await open()

    // 没有后台任务时确认框和以前一样，不多一块
    const newer = p.locator('li').filter({ hasText: 'v0.11.9-dev' }).getByRole('button', { name: '更新到此版本' })
    await newer.click()
    await dialog.getByText('更新到 v0.11.9-dev？').waitFor()
    if (await list.count()) errors.push('更新：没有后台任务，确认框里却多了一块')
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    await dialog.waitFor({ state: 'detached' })

    // 正在下文件：确认框里列出来
    await download('big.zip')
    await newer.click()
    await list.getByText('下载 big.zip').waitFor()
    await settle(p)
    await check(p, '更新-确认时列出后台任务', ['这些后台任务还在跑', '下载 big.zip', '强制更新'])
    await dialog.getByRole('button', { name: '更新', exact: true }).click()

    // 新版本下好了，等着：写明在等哪个，程序文件没动
    const wait = p.getByText('等待后台任务结束（还有 1 个）')
    await wait.waitFor({ timeout: 20000 })
    await settle(p)
    await check(p, '更新-等后台任务', ['正在等这些后台任务做完', '下载 big.zip'])
    await new Promise((r) => setTimeout(r, 1500))
    if (!(await wait.isVisible()) || program() !== '// old\n') errors.push('更新：后台任务还没做完就替换了程序')

    // 不等了：先停掉下载，再替换
    await p.getByRole('button', { name: '强制更新' }).click()
    await list.getByText('下载 big.zip').waitFor()
    await settle(p)
    await check(p, '更新-强制更新', ['也会停掉这些后台任务'])
    await dialog.getByRole('button', { name: '强制更新' }).click()
    await p.getByText('正在重启，完成后页面会自动刷新').waitFor({ timeout: 20000 })
    if (program() !== '// new 0.11.9-dev\n') errors.push(`更新：强制更新后程序文件没换：${program()}`)
    if ((await jobs()).join() !== '下载 big.zip canceled') errors.push(`更新：下载没停：${await jobs()}`)
    if (!existsSync(path.join(api.dataDir, 'dl/big.zip.part'))) errors.push('更新：下了一半的没留着，更新后要从头下')

    // 退回上一版：同样先列出来，确认了才停。这里不真的重启，版本号还是老的，把留着的那份标成更早的才出「回到上一个版本」
    writeFileSync(path.join(api.dataDir, 'cache/updates/previous/version.txt'), '0.11.4')
    // 换完程序 0.8 秒后才真正重启，重启前会再停一遍后台任务：等过了这一下再开始新的下载
    await new Promise((r) => setTimeout(r, 1500))
    await download('other.zip')
    await p.reload()
    await open()
    await p.getByRole('button', { name: /回到上一个版本/ }).click()
    await list.getByText('下载 other.zip').waitFor()
    await settle(p)
    await check(p, '更新-退回时列出后台任务', ['会先停掉这些正在跑的后台任务'])
    if (program() !== '// new 0.11.9-dev\n') errors.push('退回：还没确认就换了程序')
    await dialog.getByRole('button', { name: '回到上一个版本' }).click()
    await p.getByText('正在重启，完成后页面会自动刷新').waitFor({ timeout: 20000 })
    if (program() !== '// old\n') errors.push('退回：程序文件没换回来')
    if ((await jobs()).some((x) => x.endsWith('running'))) errors.push(`退回：下载没停：${await jobs()}`)
  })
} finally {
  mirror.closeAllConnections()
  mirror.close()
}
