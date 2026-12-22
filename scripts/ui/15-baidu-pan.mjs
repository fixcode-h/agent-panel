/**
 * 界面检查分片：小工具「百度网盘下载」连真服务端 + 假 bdpan（scripts/fake-cli/fake-bdpan.mjs，不联网、不要账号）
 *
 * 走一遍真的会用到的路：授权两步 → 我的网盘 → 贴整段分享文字 → 勾文件夹 → 下到本机 → 交给百度客户端 → 退出登录。
 * 不点「下载并安装」：那会去百度下载真的安装器（安装流程在 server/tools/baidu-pan/baidu-pan.test.ts 里用假安装器测）
 */
import { existsSync } from 'node:fs'
import { mkdir, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { runRealShard } from './harness.mjs'

let home = ''
const FAKE = path.resolve(import.meta.dirname, '../fake-cli/fake-bdpan.mjs')

await runRealShard(
  import.meta.filename,
  async ({ base, page, check, errors, settle }) => {
    const p = await page({ width: 1440, height: 960 })
    // 不真的打开新窗口：只记下要打开的地址
    await p.addInitScript(() => {
      window.__opened = []
      window.open = (url) => (window.__opened.push(url), null)
    })
    const opened = () => p.evaluate(() => window.__opened.at(-1) ?? '')
    const button = (name) => p.getByRole('button', { name, exact: true })
    const file = (name) => p.locator(`[data-pan-file="${name}"]`)
    const row = (state) => p.locator(`[data-download-row="${state}"]`)

    await p.goto(base + '#/tools/baidu-pan')
    await p.locator('[data-pan-step="2-now"]').waitFor({ timeout: 20000 })
    await settle(p)
    await check(p, '百度网盘-授权须知', ['连接你的百度网盘', '公用电脑用完要点「退出登录」'])

    // 授权：先给网页，没同意就点「我已授权」要说清楚；同意后再点才登录
    await button('知道了，去授权').click()
    await button('打开授权网页').click()
    if (!(await opened()).startsWith('https://openapi.baidu.com/')) errors.push('百度网盘：授权网页的地址不对')
    await button('我已授权').click()
    await check(p, '百度网盘-还没同意', ['还没查到你的授权'])
    await writeFile(path.join(home, '.fake-bdpan/granted'), '')
    await button('我已授权').click()
    await p.locator('[data-pan-account]').waitFor()
    // 登录后直接看到自己网盘里的文件
    await file('我的备份.zip').waitFor()
    await check(p, '百度网盘-我的网盘', ['测试用户', '普通账号', '已用 1.25 TB / 2.00 TB', '压缩包'])

    // 整段分享文字：拆成网址和提取码；勾了文件夹，里面的跟着选上、不能单独去掉
    await p
      .getByRole('textbox', { name: '分享链接' })
      .fill('通过网盘分享的文件：资料等\n链接: https://pan.baidu.com/s/1DemoShare 提取码: demo')
    if ((await p.getByRole('textbox', { name: '提取码' }).inputValue()) !== 'demo')
      errors.push('百度网盘：没从整段文字里认出提取码')
    await button('打开').click()
    await file('虚幻引擎资料').getByRole('checkbox').click()
    await button('虚幻引擎资料').click()
    if (!(await file('第一章.pdf').getByRole('checkbox').isDisabled()))
      errors.push('百度网盘：勾了文件夹，里面的文件还能单独去掉')
    await button('返回上一层').click()
    await file('虚幻引擎资料').getByRole('checkbox').click()
    await file('说明.txt').getByRole('checkbox').click()
    await check(p, '百度网盘-选好了', ['已选 1 项，共 1.2 KB'])
    await p.getByRole('radio', { name: '大图标' }).click()
    await check(p, '百度网盘-大图标')
    await p.getByRole('radio', { name: '列表' }).click()

    // 下到本机：文件真的落在下载文件夹
    await button('下载').click()
    await button('传输列表').click()
    await row('done').waitFor({ timeout: 15000 })
    if (!existsSync(path.join(home, 'Downloads/说明.txt'))) errors.push('百度网盘：显示下完了，但下载文件夹里没有文件')
    await check(p, '百度网盘-下完了', ['已结束 1'])

    // 交给百度客户端：只存到网盘，给打开网盘的按钮。切走再回来，分享还开着
    await button('分享链接').click()
    await file('示例视频.mp4').click()
    await button('交给百度客户端').click()
    await button('传输列表').click()
    await button('去百度网盘下').click({ timeout: 15000 })
    if (!(await opened()).startsWith('https://pan.baidu.com/')) errors.push('百度网盘：没有打开百度网盘')
    if (existsSync(path.join(home, 'Downloads/示例视频.mp4'))) errors.push('百度网盘：交给客户端的不该下到本机')
    await check(p, '百度网盘-交给客户端', ['已存到网盘'])
    await button('清空记录').click()
    await p.locator('[data-pan-empty]').waitFor()

    // 退出登录要确认，退了回到连接引导
    await button('账号操作').click()
    await p.getByRole('menuitem', { name: '退出登录' }).click()
    await p.getByRole('dialog').getByRole('button', { name: '退出登录' }).click()
    await button('我的网盘').click()
    await p.locator('[data-pan-setup]').waitFor()
    await check(p, '百度网盘-退出登录')
  },
  {
    // 官方安装器装到 ~/.local/bin：把假的放在同一个位置，面板会按目录找到它
    beforeStart: async ({ homeDir }) => {
      home = homeDir
      await mkdir(path.join(home, '.local/bin'), { recursive: true })
      await symlink(FAKE, path.join(home, '.local/bin/bdpan'))
    },
  },
)
