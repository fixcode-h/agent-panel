/**
 * 界面检查分片：小工具「程序走代理」，连真服务端 + 真的代理内核（mihomo）+ 本机假链路，不出网。
 * 接管组件用假的（云端没有 Windows），所以从每个程序自己的本机端口发请求，当成是那个程序在上网。
 *
 * 走一遍真的会用到的路：装组件 → 加订阅和静态 IP → 从本机程序里选 → 看连接 → UDP 开关 → 关程序 / 代理 / 总开关 →
 * 静态 IP 断线、恢复 → 换线路 → 移除、删除。走没走代理、停没停都从端口真的发一次请求，不只看页面写了什么。
 * 右键菜单、批量加静态 IP、换程序文件、断开连接这些在 17b-app-proxy-manage
 */
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { testKernel } from '../app-proxy/kernel.mjs'
import { EXIT, PASS, USER, startLab, udpViaSocks, viaSocks } from '../app-proxy/lab.mjs'
import { fakeApps } from '../app-proxy/ui-apps.mjs'
import { runRealShard } from './harness.mjs'

const lab = await startLab()
/** 跑检查的机器自己设着代理时，页面会多一条「系统代理指着…」；那一条在 17b 里看 */
const NO_PROXY = { HTTPS_PROXY: '', https_proxy: '', HTTP_PROXY: '', http_proxy: '' }

await runRealShard(
  import.meta.filename,
  async ({ base, page, check, errors, settle, api }) => {
    const p = await page({ width: 1440, height: 900 })
    const button = (name, within = p) => within.getByRole('button', { name, exact: true })
    const sw = (name) => p.getByRole('switch', { name, exact: true })
    const row = (name) => p.locator(`[data-row="${name}"]`)
    const dialog = () => p.getByRole('dialog')
    const state = (s) => p.locator(`[data-app-proxy-program][data-state="${s}"]`).waitFor({ timeout: 20000 })
    const overview = () => api.call('GET', '/tools/app-proxy')
    const portOf = async (name) => (await overview()).config.programs.find((a) => a.name === name).port
    const siteHits = () =>
      lab.hops.filter((h) => h.hop === 'site' && !h.to.startsWith('check.') && !h.to.startsWith('ip.')).length
    /** 从这个程序的端口上网：通的话返回网站看到的 IP */
    const visit = async (name, host = 'api.example') => {
      const text = await viaSocks(await portOf(name), host, { timeoutMs: 4000 })
      return text ? /"ip":"([^"]+)"/.exec(text)?.[1] : null
    }
    const mustBlock = async (name, when) => {
      const before = siteHits()
      if ((await visit(name, 'blocked.example')) || siteHits() !== before) errors.push(`${when}：${name} 还能上网`)
    }
    const mustSee = async (name, ip, when) => {
      const got = await visit(name)
      if (got !== ip) errors.push(`${when}：${name} 应该从 ${ip} 出去，实际是 ${got}`)
    }

    // 「面板里的 Agent」按 PATH 里有没有这个命令列：放一个自己的，不指望跑检查的机器上装了 Claude Code
    writeFileSync(path.join(api.binDir, 'claude'), '#!/bin/sh\necho "2.1.0 (Claude Code)"\n', { mode: 0o755 })

    // —— 第一次设置 ——
    await p.goto(base + '#/tools/app-proxy')
    await p.locator('[data-app-proxy-step="1-now"]').waitFor({ timeout: 20000 })
    await settle(p)
    await check(p, '程序走代理-第一次', [
      '装接管组件',
      '全部流量转进代理',
      '会弹一次管理员确认',
      '选进来的程序全部从代理出去',
    ])
    await button('安装').click()
    // 下载时能取消；取消后再试一次，到了装驱动这一步就停不下来，写明原因、不给取消
    const setup = p.locator('[data-app-proxy-job]')
    await setup.locator('[data-tool-steps-cancel]').click()
    await setup.getByText('已取消').waitFor({ timeout: 5000 })
    if ((await overview()).capture.state !== 'missing') errors.push('程序走代理：取消安装后组件还是装上了')
    await button('再试一次').click()
    await setup.locator('[data-step="driver"][data-state="run"]').waitFor({ timeout: 10000 })
    await check(p, '程序走代理-装驱动停不下来', ['中途停不下来'])
    if (await setup.locator('[data-tool-steps-cancel]').count()) errors.push('程序走代理：正在装驱动还给取消')
    await p.getByRole('button', { name: /安装接管组件/ }).click()
    await dialog().getByText('中途停不下来').waitFor()
    if (await button('取消', dialog()).count()) errors.push('后台任务：正在装驱动还给取消')
    await p.keyboard.press('Escape')
    await p.locator('[data-app-proxy-step="2-now"]').waitFor({ timeout: 20000 })
    await check(p, '程序走代理-组件装好了', ['跟着 Windows 启动，面板关着也照样走代理'])

    await p.getByRole('textbox', { name: '订阅地址' }).fill('https://127.0.0.1:1/none')
    await button('读取节点').click()
    await p.getByText('没取到订阅').waitFor({ timeout: 30000 })
    // 上面是故意填错的地址：接口按约定回 400，浏览器会记一条，不算出错
    errors.length = 0
    await p.getByRole('textbox', { name: '订阅地址' }).fill(lab.subUrl)
    await button('读取节点').click()
    await p.locator('[data-app-proxy-step="3-now"]').waitFor({ timeout: 30000 })

    // 静态 IP：密码不对时写明，改对再加
    const line = p.getByRole('textbox', { name: '静态 IP' })
    await line.fill(`127.0.0.1:${lab.ports.static}:${USER}:wrong`)
    await button('检测并添加').click()
    await button('检测', dialog()).click()
    await dialog().locator('[data-app-proxy-probe="false"]').waitFor({ timeout: 40000 })
    await check(p, '程序走代理-静态IP密码不对', ['连上订阅节点', '账号或密码不对', '仍然添加'])
    await dialog().locator('input[type=password]').fill(PASS)
    await button('检测', dialog()).click()
    await dialog().locator('[data-app-proxy-probe="true"]').waitFor({ timeout: 40000 })
    await check(p, '程序走代理-静态IP检测通过', ['账号密码正确', 'SOCKS5', EXIT.static])
    await button('添加', dialog()).click()
    await dialog().waitFor({ state: 'detached' })

    // 选程序：第三方的列出来，Windows 自带的、运行库不列
    const picker = p.locator('[data-app-proxy-picker]')
    await picker.locator('[data-app="Google Chrome"]').waitFor({ timeout: 20000 })
    for (const name of ['Microsoft Edge', '记事本', 'Microsoft Visual C++ 2022 X64 Runtime'])
      if (await picker.locator(`[data-app="${name}"]`).count())
        errors.push(`选程序：不该列出 Windows 自带的「${name}」`)
    await picker.locator('[data-app="Claude Code"]').click()
    await picker.locator('[data-app="Google Chrome"]').getByRole('checkbox').click()
    await settle(p)
    await check(p, '程序走代理-选程序', ['面板里的 Agent', '装在这台电脑上的', 'Discord', '让这 2 个走代理'])
    await button('让这 2 个走代理').click()

    // —— 正式页面 ——
    await row('Claude Code').waitFor({ timeout: 20000 })
    await state('on')
    await mustSee('Claude Code', EXIT.static, '刚加好')
    await mustSee('Google Chrome', EXIT.static, '刚加好')
    // 一直开着的连接：看得到，关开关时要断
    const port = await portOf('Claude Code')
    const slow = viaSocks(port, 'stream.example', { path: '/slow', timeoutMs: 60000 })
    await p.locator('[data-app-proxy-conns="live"]').getByText('stream.example:80').waitFor({ timeout: 15000 })
    await p.locator('[data-chain-node="exit"]').getByText(EXIT.static).waitFor({ timeout: 20000 })
    await settle(p)
    await check(p, '程序走代理-走着代理', [
      '2 个程序走代理',
      '走代理中',
      '统一出口',
      'stream.example:80',
      '接管组件运行中',
    ])

    // UDP：线路测出能转，浏览器默认开、Agent 默认不开；从端口真的发一个，看从哪出去
    const udp = sw('UDP 也走代理')
    const udpOn = async () => (await udp.getAttribute('aria-checked')) === 'true'
    await p.getByText('没开。网页和 Agent 会改用 TCP').waitFor()
    if (await udpOn()) errors.push('UDP：Agent 默认不该开')
    await udp.click()
    await p.getByText('也从这条线路出去').waitFor({ timeout: 20000 })
    const from = await udpViaSocks(await portOf('Claude Code'))
    if (from !== EXIT.static) errors.push(`UDP 应该从 ${EXIT.static} 出去，实际是 ${from}`)
    await settle(p)
    await check(p, '程序走代理-UDP也走代理', ['UDP 也走代理', '语音、游戏、网页的 QUIC 这些也从这条线路出去'])
    await udp.click()
    await p.getByText('没开。网页和 Agent 会改用 TCP').waitFor()

    // 关程序的开关：暂停联网、开着的连接也断，别的程序照常
    const cutAt = Date.now()
    await sw('Claude Code 走代理').first().click()
    await state('off')
    await slow
    if (Date.now() - cutAt > 8000) errors.push('关掉开关后，开着的连接没有断')
    await mustBlock('Claude Code', '关了程序的开关')
    await mustSee('Google Chrome', EXIT.static, '关了别的程序的开关')
    await p.locator('[data-app-proxy-conns="blocked"]').getByText('blocked.example:80').waitFor({ timeout: 10000 })
    await settle(p)
    await check(p, '程序走代理-开关关了', [
      '开关关着，这个程序暂停联网',
      '打开后接着走代理',
      '1 个走代理，1 个已关',
      'blocked.example:80',
    ])

    // 连点：最后停在开就要能上网
    for (let i = 0; i < 7; i++) await sw('Claude Code 走代理').first().click()
    await state('on')
    await mustSee('Claude Code', EXIT.static, '连点 7 次停在开')

    // 关代理：走它的都断，不会自己换到订阅节点
    await p.getByRole('switch', { name: '启用「静态 IP · JP」' }).click()
    await state('poff')
    await mustBlock('Claude Code', '关了静态 IP')
    await mustBlock('Google Chrome', '关了静态 IP')
    await check(p, '程序走代理-代理关了', ['「静态 IP · JP」关着，这个程序暂停联网', '不会改成直接上网'])
    await button('打开「静态 IP · JP」').click()
    await state('on')

    // 总开关
    await sw('总开关').click()
    await state('alloff')
    await mustBlock('Google Chrome', '关了总开关')
    await sw('总开关').click()
    await state('on')
    await mustSee('Google Chrome', EXIT.static, '打开总开关')

    // 静态 IP 断线：停下来等、写明原因；恢复后自己接上
    await lab.stop('static')
    await button('更多').first().click()
    await p.getByRole('menuitem', { name: '重新检测线路' }).click()
    await state('down')
    await mustBlock('Claude Code', '静态 IP 断线')
    await check(p, '程序走代理-断线', ['静态 IP 连不上', '没有改从别的线路出去', '2 个程序在等它恢复'])
    await row('静态 IP · JP').getByRole('button').first().click()
    await p.locator('[data-app-proxy-static]').waitFor()
    await check(p, '程序走代理-静态IP断线', ['已经断了', '走它，在等它恢复', '最近一小时'])
    await lab.start('static')
    await button('现在重试').click()
    await p.locator('[data-app-proxy-notice="down"]').waitFor({ state: 'detached', timeout: 20000 })
    await mustSee('Claude Code', EXIT.static, '静态 IP 恢复')
    await settle(p)
    await check(p, '程序走代理-静态IP', ['能用', '今天断过', '1 次', 'SOCKS5', '能转', '走它的程序'])

    // 订阅页：测速、固定一个节点
    await row('测试机场').getByRole('button').first().click()
    await p.locator('[data-app-proxy-sub]').waitFor()
    await button('全部测速').click()
    const node = p.locator('[data-node*="新加坡"]')
    await node.getByText('ms').waitFor({ timeout: 20000 })
    await node.hover()
    await button('固定用它', node).click()
    await node.getByText('在用').waitFor({ timeout: 20000 })
    await settle(p)
    await check(p, '程序走代理-订阅', ['3 个节点，3 个能用', '没用，共 100.00 GB', '固定用「🇸🇬 新加坡 01」'])

    // 给一个程序单独指定走订阅：出口变了，另一个不变
    await row('Google Chrome').getByRole('button').first().click()
    await p.getByRole('combobox', { name: '线路' }).click()
    await p.getByRole('option', { name: '只走「测试机场」' }).click()
    await p.locator('[data-chain-node="static"]').waitFor({ state: 'detached', timeout: 20000 })
    await state('on')
    await mustSee('Google Chrome', EXIT.node, '单独走订阅')
    await mustSee('Claude Code', EXIT.static, '别的程序换了线路')

    // 再加程序：已经在名单里的不能再选；搜索；直接填路径；取消不加
    await button('添加程序').first().click()
    await picker.locator('[data-app="Google Chrome"]').getByText('已在名单里').waitFor({ timeout: 20000 })
    await picker.getByPlaceholder('搜程序').fill('disc')
    if (await picker.locator('[data-app="Microsoft Visual Studio Code"]').count()) errors.push('选程序：搜索没起作用')
    await picker.locator('[data-app="Discord"]').click()
    await picker.getByRole('tab', { name: '浏览文件' }).click()
    await picker.getByRole('textbox', { name: '程序的完整路径' }).fill('D:\\Tools\\app.exe')
    await button('加上', picker).click()
    await check(p, '程序走代理-添加程序', ['Discord', 'app', '添加 2 个', '没加进来的程序照常上网'])
    await button('取消', dialog()).click()
    if ((await overview()).config.programs.length !== 2) errors.push('添加程序：点了取消还是加了')
    await button('添加程序').first().click()
    await picker.locator('[data-app="Discord"]').click()
    await button('添加 1 个', dialog()).click()
    await row('Discord').waitFor({ timeout: 20000 })
    await state('on')
    await mustSee('Discord', EXIT.static, '后加的程序')

    // 刷新页面：都还在
    await p.reload()
    await row('Discord').waitFor({ timeout: 20000 })

    // 移除：取消不动，确认后端口也没了
    await row('Discord').getByRole('button').first().click()
    await button('更多').first().click()
    await p.getByRole('menuitem', { name: '从名单移除' }).click()
    await check(p, '程序走代理-移除确认', ['把「Discord」从名单移除？', '移除后它直接上网'])
    await button('取消', p.getByRole('dialog')).click()
    if (!(await row('Discord').count())) errors.push('移除：点了取消还是移了')
    await button('更多').first().click()
    await p.getByRole('menuitem', { name: '从名单移除' }).click()
    await button('移除', p.getByRole('dialog')).click()
    await row('Discord').waitFor({ state: 'detached', timeout: 20000 })

    // 删掉静态 IP：走它的停下来，不悄悄换到订阅
    await row('静态 IP · JP').getByRole('button').first().click()
    await button('更多').first().click()
    await p.getByRole('menuitem', { name: '删除' }).click()
    await check(p, '程序走代理-删代理确认', ['Claude Code 走它', '不会改成直接上网'])
    await button('删除', p.getByRole('dialog')).click()
    await row('静态 IP · JP').waitFor({ state: 'detached', timeout: 20000 })
    await row('Claude Code').getByRole('button').first().click()
    await state('none')
    await mustBlock('Claude Code', '删掉了它的代理')
    // 在「怎么走」里换到订阅就恢复
    await p.getByRole('combobox', { name: '线路' }).click()
    await p.getByRole('option', { name: '只走「测试机场」' }).click()
    await state('on')
    await mustSee('Claude Code', EXIT.node, '换到订阅')

    // 卸载组件：说清楚名单不再起作用
    await p.locator('[data-app-proxy-engine]').click()
    await p.getByRole('menuitem', { name: '卸载' }).click()
    await button('卸载', p.getByRole('dialog')).click()
    await p.locator('[data-app-proxy-capture="missing"]').waitFor({ timeout: 20000 })
    await state('bare')
    await check(p, '程序走代理-没装组件', ['名单里的程序现在直接上网', '没接管，在直接上网'])
    await button('安装').click()
    await state('on')

    // 窄屏：上下排，不横向溢出
    const m = await page({ width: 390, height: 844 })
    await m.goto(base + '#/tools/app-proxy')
    await m.locator('[data-app-proxy-program]').waitFor({ timeout: 20000 })
    await settle(m)
    await check(m, '程序走代理-手机', ['走代理中', '怎么走'])
  },
  {
    env: {
      ...lab.env,
      ...NO_PROXY,
      AGENT_PANEL_MIHOMO: await testKernel(),
      AGENT_PANEL_APP_CAPTURE: 'fake',
      AGENT_PANEL_FAKE_APPS: fakeApps().file,
      // 每步慢一点，赶得上点取消、看得到停不下来的那一步
      AGENT_PANEL_APP_CAPTURE_STEP_MS: '3000',
    },
  },
)
await lab.close()
