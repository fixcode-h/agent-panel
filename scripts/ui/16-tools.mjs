/**
 * 界面检查分片：小工具页的公共外框和「GitHub 加速下载」，连真服务端
 *
 * 拦住用户 2026-12-22 报的「右边很大的空位置」：每个工具都要铺到窗口右边和底边，分栏能拖、记得住，
 * 窄屏不横向溢出。再把下载走一遍：贴地址 → 点名来源 → 下到本机 → 取消 → 重来 → 从侧栏「后台任务」点回来、取消 → 移除 → 清空。
 * 来源用本机起的假镜像（设置里的镜像前缀），别的来源都关掉，不出网
 */
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import path from 'node:path'
import { runRealShard } from './harness.mjs'

/** 假镜像：地址是「前缀 + 完整的 GitHub 地址」。slow.zip 只发一半就停着，好点「取消」 */
const mirror = createServer((req, res) => {
  const slow = req.url.endsWith('/slow.zip')
  const body = Buffer.alloc(slow ? 400_000 : 2_000, 'x')
  res.writeHead(200, { 'content-type': 'application/zip', 'content-length': String(body.length) })
  if (req.method === 'HEAD') return void res.end()
  if (slow) return void res.write(body.subarray(0, 100_000))
  res.end(body)
})
await new Promise((ok) => mirror.listen(0, '127.0.0.1', ok))
const prefix = `http://127.0.0.1:${mirror.address().port}/`
const REL = 'https://github.com/owner/repo/releases/download/v1.0/'

let home = ''
const TOOLS = ['gh-download', 'baidu-pan', 'frp', 'app-proxy']

/** 工具的外框离窗口右边、底边还差多少，页面有没有横向溢出 */
const gaps = (p, id) =>
  p.locator(`[data-tool-frame="${id}"]`).evaluate((el) => {
    const r = el.getBoundingClientRect()
    // 最外层的分栏也要顶到右边：外框铺满了、里面却只用一窄条，等于没改
    const s = el.querySelector('[data-split-panes]')?.getBoundingClientRect() ?? r
    return {
      right: Math.round(innerWidth - r.right),
      inner: Math.round(r.right - s.right),
      bottom: Math.round(innerHeight - r.bottom),
      overflow: document.documentElement.scrollWidth - innerWidth,
    }
  })

try {
  await runRealShard(
    import.meta.filename,
    async ({ base, page, check, errors, settle, api }) => {
      await api.call('PUT', '/settings', {
        githubSources: [
          { id: 'mirror', enabled: true, prefix },
          ...['origin', 'api', 'web', 'jsdelivr'].map((id) => ({ id, enabled: false })),
          { id: 'mirror', enabled: false, prefix: 'https://v6.gh-proxy.org/' },
        ],
      })
      const p = await page({ width: 2060, height: 1030 })
      p.setDefaultTimeout(8000)
      for (const id of TOOLS) {
        await p.goto(`${base}#/tools/${id}`)
        await p.locator(`[data-tool-frame="${id}"]`).waitFor({ timeout: 20000 })
        await settle(p)
        const g = await gaps(p, id)
        if (g.right > 1 || g.inner > 1 || g.bottom > 1) errors.push(`小工具 ${id}：没铺满（${JSON.stringify(g)}）`)
        await check(p, `小工具-铺满-${id}`)
      }

      // 左边列表：搜索、点另一个工具
      await p.getByPlaceholder('搜索工具').fill('GitHub')
      await p.getByRole('button', { name: /GitHub 加速下载/ }).click()
      await p.locator('[data-tool-frame="gh-download"]').waitFor()

      const input = p.getByRole('textbox', { name: 'GitHub 地址' })
      const start = p.getByRole('button', { name: '下载', exact: true })
      const row = (state) => p.locator(`[data-download-row="${state}"]`)
      const tab = (name) => p.getByRole('tab', { name: new RegExp(`^${name}`) })
      await check(p, '加速下载-还没下过', ['还没有下载过', '能贴哪些地址'])

      // 不是 GitHub 的地址：当场说清楚，不能下
      await input.fill('https://example.com/a.zip')
      if (!(await start.isDisabled())) errors.push('加速下载：贴了别的网站的地址还能点下载')

      // 贴地址：来源面板写出换好的地址，点名这个来源下到本机
      await input.fill(`${REL}small.zip`)
      await p
        .locator('[data-gh-sources]')
        .getByRole('radio', { name: new RegExp(prefix) })
        .click()
      await check(p, '加速下载-认出地址', ['small.zip', `${prefix}${REL}small.zip`])
      await start.click()
      await row('done').waitFor({ timeout: 15000 })
      const saved = path.join(home, 'Downloads/small.zip')
      if (!existsSync(saved) || readFileSync(saved).length !== 2000)
        errors.push('加速下载：显示下完了，但下载文件夹里的文件不对')
      if (await input.inputValue()) errors.push('加速下载：开始下载后地址栏没清空')

      // 下着的能取消；左边列表和标题上写着几个在下；没下成的能重来
      await input.fill(`${REL}slow.zip`)
      await start.click()
      await row('running').waitFor()
      await p.locator('[data-tool-frame] header').getByText('1 个在下载').waitFor()
      await p.getByRole('button', { name: /GitHub 加速下载.*1 个在下载/ }).waitFor()
      await check(p, '加速下载-下载中')
      await row('running').getByRole('button', { name: '取消' }).click()
      await row('cancelled').waitFor()
      await tab('没下成').click()
      if (await row('done').count()) errors.push('加速下载：「没下成」页签里还有下完的')
      await row('cancelled').getByRole('button', { name: '重新下载' }).click()
      await tab('下载中').click()
      await row('running').waitFor()
      // 在别的页面上也看得到：侧栏底部有这一条，点开看日志、点回工具页、取消
      await p.goto(`${base}#/tools/frp`)
      await p.locator('[data-tool-frame="frp"]').waitFor()
      const side = p.getByRole('button', { name: /下载 slow\.zip/ })
      await side.click()
      const jobs = p.getByRole('dialog')
      await check(p, '加速下载-后台任务', ['后台任务', '下载 slow.zip', '下载来源：镜像前缀', '去工具页'])
      await jobs.getByRole('button', { name: '去工具页' }).click()
      await jobs.waitFor({ state: 'detached' })
      await p.locator('[data-tool-frame="gh-download"]').waitFor()
      await side.click()
      await jobs.getByRole('button', { name: '取消', exact: true }).click()
      await jobs.getByText('已取消').first().waitFor()
      await p.keyboard.press('Escape')
      // 弹窗里的那几行也叫这个名字：先等弹窗关掉
      await jobs.waitFor({ state: 'detached' })
      await side.waitFor({ state: 'detached' })
      if (existsSync(path.join(home, 'Downloads/slow.zip.part'))) errors.push('加速下载：取消后还留着半截文件')
      await tab('全部').click()
      await row('cancelled').first().waitFor()

      // 移除一条，再清空：文件不动
      await row('done').getByRole('button', { name: '从记录里移除' }).click()
      await row('done').waitFor({ state: 'detached' })
      await p.getByRole('button', { name: '清空已结束的' }).click()
      await p.getByText('还没有下载过').waitFor()
      if (!existsSync(saved)) errors.push('加速下载：清记录把下好的文件也删了')

      // 分栏：往左拖 120px 来源那一栏变宽，刷新后还是这么宽
      const pane = p.locator('[data-gh-sources]')
      const before = (await pane.boundingBox()).width
      const bar = await p.locator('[data-tool-frame] [role="separator"]').boundingBox()
      await p.mouse.move(bar.x + bar.width / 2, bar.y + 200)
      await p.mouse.down()
      await p.mouse.move(bar.x - 120, bar.y + 200, { steps: 4 })
      await p.mouse.up()
      const wide = (await pane.boundingBox()).width
      if (wide < before + 100) errors.push(`加速下载：拖分栏没变宽（${before} → ${wide}）`)
      await p.reload()
      await pane.waitFor()
      const kept = (await pane.boundingBox()).width
      if (Math.abs(kept - wide) > 2) errors.push(`加速下载：刷新后分栏宽度没记住（${wide} → ${kept}）`)

      // 窄窗口和手机：上下排，不横向溢出
      for (const size of [
        { width: 1100, height: 760 },
        { width: 390, height: 844 },
      ]) {
        await p.setViewportSize(size)
        for (const id of TOOLS) {
          await p.goto(`${base}#/tools/${id}`)
          await p.locator(`[data-tool-frame="${id}"]`).waitFor()
          await settle(p)
          const g = await gaps(p, id)
          if (g.overflow > 0 || g.right > 1)
            errors.push(`小工具 ${id}：${size.width} 宽时横向溢出或没铺满（${JSON.stringify(g)}）`)
          await check(p, `小工具-${size.width}-${id}`)
        }
      }
    },
    {
      beforeStart: async ({ homeDir }) => {
        home = homeDir
      },
    },
  )
} finally {
  mirror.closeAllConnections()
  mirror.close()
}
