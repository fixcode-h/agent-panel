/**
 * 界面检查分片：小工具「程序走代理」的日常管理，环境和 17-app-proxy 一样（真内核 + 本机假链路，不出网）。
 *
 * 用户 2026-12-22 报的三条都在这里核对：静态 IP 加得上（标题条、列表底下、线路图上、右键、一次好几个）、
 * 加进来的程序移得掉（行上、页头、右键）、每一处都有右键菜单。
 * 再加上当时补的：改名、换程序文件、同名没管到的提醒、断开连接、清空记录、在别的页面上提醒走不了代理；
 * 用户 2026-12-27 报的（要全部走代理，不是拦着）：旧组件提示重新安装、线路不转 UDP、系统代理指着别的软件
 */
import { testKernel } from '../app-proxy/kernel.mjs'
import { EXIT, NODES, PASS, USER, startLab, viaSocks } from '../app-proxy/lab.mjs'
import { CHROME, DISCORD, fakeApps } from '../app-proxy/ui-apps.mjs'
import { runRealShard } from './harness.mjs'

const lab = await startLab()
for (const n of NODES) lab.noUdp.add(n)
const apps = fakeApps()
const CLAUDE = 'C:\\Users\\me\\AppData\\claude-code\\2.1.354\\3c0bcad9fa80\\claude.exe'
const STRAY = 'D:\\npm\\claude\\claude.exe'
const LINE = `127.0.0.1:${lab.ports.static}:${USER}:${PASS}`

/** 页面上反复用到的几样 */
function helpers({ p, api, errors, settle }) {
  const h = {
    button: (name, within = p) => within.getByRole('button', { name, exact: true }),
    row: (name) => p.locator(`[data-row="${name}"]`),
    dialog: () => p.getByRole('dialog'),
    item: (name) => p.getByRole('menuitem', { name }),
    state: (s) => p.locator(`[data-app-proxy-program][data-state="${s}"]`).waitFor({ timeout: 20000 }),
    overview: () => api.call('GET', '/tools/app-proxy'),
    program: async (name) => (await h.overview()).config.programs.find((a) => a.name === name),
    open: async (name) => {
      await h.row(name).getByRole('button').first().click()
      await settle(p)
    },
    /** 右键点开菜单，核对里面有没有这几项 */
    menu: async (at, want, where, opts) => {
      await at.click({ button: 'right', ...opts })
      await p.getByRole('menu').first().waitFor({ timeout: 5000 })
      await settle(p)
      const got = (await p.getByRole('menu').first().innerText()).replace(/\s+/g, ' ')
      for (const w of want) if (!got.includes(w)) errors.push(`${where}的右键菜单里没有「${w}」：${got}`)
    },
    close: async () => {
      await p.keyboard.press('Escape')
      await p.getByRole('menu').first().waitFor({ state: 'detached', timeout: 5000 })
    },
    visit: async (name) => {
      // 给足时间：好几个分片一起跑时，刚重启的内核 4 秒内回不来，会被当成「没出去」
      const text = await viaSocks((await h.program(name)).port, 'api.example', { timeoutMs: 15000 })
      return text ? /"ip":"([^"]+)"/.exec(text)?.[1] : null
    },
    mustSee: async (name, ip, when) => {
      const got = await h.visit(name)
      if (got !== ip) errors.push(`${when}：${name} 应该从 ${ip} 出去，实际是 ${got}`)
    },
    paste: (at, text) =>
      at.evaluate((el, v) => {
        const data = new DataTransfer()
        data.setData('text/plain', v)
        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
      }, text),
  }
  return h
}

const POINTED = '127.0.0.1:7897'

/** 上一版的组件：第一次设置的页面上就能更新，不用等选完程序 */
async function oldComponent({ p, h, check, settle }) {
  await p.locator('[data-app-proxy-step="3-now"]').waitFor({ timeout: 20000 })
  await settle(p)
  await check(p, '程序走代理-组件是上一版', ['接管组件要更新一次', '重新安装', '测试机场'])
  await h.button('重新安装').click()
  await p.getByText('面板关着也照样走代理').waitFor({ timeout: 20000 })
}

/** 系统代理指着别的代理软件：提醒一次，点过不再说；线路不转 UDP 时写明怎么走 */
async function routeNotes({ p, h, check, settle, errors }) {
  const notice = p.locator('[data-app-proxy-notice="pointed"]')
  await h.open('Google Chrome')
  await h.state('on')
  await notice.waitFor({ timeout: 20000 })
  await p.getByRole('switch', { name: 'UDP 也走代理' }).click()
  await p.getByText('这条线路不转 UDP').waitFor({ timeout: 20000 })
  await settle(p)
  await check(p, '程序走代理-系统代理指着别的软件', [
    `这台电脑的系统代理指着 ${POINTED}`,
    '打开 Windows 代理设置',
    '这条线路不转 UDP。网页和 Agent 会改用 TCP，照样走代理',
  ])
  await h.button('知道了', notice).click()
  await notice.waitFor({ state: 'detached', timeout: 5000 })
  await p.reload()
  await h.open('Google Chrome')
  await h.state('on')
  await settle(p)
  if (await notice.count()) errors.push('系统代理提醒：点过「知道了」刷新后又出来了')
  await h.open('测试机场')
  await p.locator('[data-app-proxy-udp="no"]').waitFor({ timeout: 10000 })
}

/** 加静态 IP：从程序的线路图上加一个，再从标题条一次粘贴好几个 */
async function addStatics({ p, h, check, settle, errors }) {
  const { button, dialog, row, item } = h
  await h.open('Claude Code')
  await h.state('on')
  await h.mustSee('Claude Code', EXIT.node, '只有订阅时')
  await settle(p)
  await check(p, '程序走代理-线路上还没有静态IP', ['加静态 IP', '添加静态 IP', '添加订阅', '添加代理', '移除'])
  await p.locator('[data-chain-node="add-static"]').click()
  await dialog().getByRole('textbox', { name: '粘贴服务商给的一行' }).fill(LINE)
  await dialog().getByRole('textbox', { name: '名字' }).fill('家里的 IP')
  await dialog().getByRole('combobox', { name: '谁走它' }).click()
  await p.getByRole('option', { name: '只让「Claude Code」走它' }).click()
  await button('检测', dialog()).click()
  await dialog().locator('[data-app-proxy-probe="true"]').waitFor({ timeout: 40000 })
  await check(p, '程序走代理-给一个程序加静态IP', ['账号密码正确', '只让「Claude Code」走它'])
  await button('添加', dialog()).click()
  await dialog().waitFor({ state: 'detached' })
  await p.locator('[data-chain-node="static"]').waitFor({ timeout: 20000 })
  await h.state('on')
  await h.mustSee('Claude Code', EXIT.static, '给它加了静态 IP')
  await h.mustSee('Google Chrome', EXIT.node, '只给别的程序加了静态 IP')

  await button('添加代理').click()
  await item('静态 IP').click()
  await h.paste(
    dialog().getByRole('textbox', { name: '粘贴服务商给的一行' }),
    `${LINE}\n127.0.0.1:${lab.ports.static}:other:wrong\n\n这行不对`,
  )
  await dialog().locator('[data-app-proxy-many]').waitFor({ timeout: 5000 })
  await button('检测并添加 2 个', dialog()).click()
  await dialog().locator('[data-many="ok"]').waitFor({ timeout: 40000 })
  await dialog().locator('[data-many="fail"]').waitFor({ timeout: 40000 })
  await settle(p)
  await check(p, '程序走代理-一次加好几个静态IP', ['账号或密码不对', '还有 1 行拆不开', '没通的也加上'])
  await button('没通的也加上', dialog()).click()
  await button('完成', dialog()).click()
  await dialog().waitFor({ state: 'detached' })
  const names = (await h.overview()).config.proxies.map((x) => x.name)
  if (names.length !== 4 || new Set(names).size !== 4) errors.push(`一次加好几个：名字应该各不相同，实际是 ${names}`)
  // 列表底下的入口也开得了；取消不加
  await button('添加静态 IP').click()
  await button('取消', dialog()).click()
  await dialog().waitFor({ state: 'detached' })
  await row('家里的 IP').waitFor()
}

/** 右键菜单：程序、代理、节点、线路图、空白处；从菜单里真的做几件事 */
async function menus({ p, h, check, settle, errors }) {
  const { button, dialog, row, item } = h
  await h.menu(
    row('Google Chrome'),
    ['换线路', '断开现有连接', '改名', '换程序文件', '打开所在文件夹', '从名单移除'],
    '程序',
  )
  await check(p, '程序走代理-程序的右键菜单', ['从名单移除'])
  await item('换线路').hover()
  await p.getByRole('menuitem', { name: '只走「家里的 IP」' }).click()
  await p.waitForFunction(() => !document.querySelector('[role="menu"]'))
  await settle(p)
  await h.mustSee('Google Chrome', EXIT.static, '右键换了线路')

  await row('Google Chrome').click({ button: 'right' })
  await item('改名').click()
  await dialog().getByRole('textbox', { name: '名字' }).fill('浏览器')
  await button('保存', dialog()).click()
  await row('浏览器').waitFor({ timeout: 10000 })

  await h.menu(row('家里的 IP'), ['设成统一出口', '让程序走它', '重新检测', '改地址和密码', '删除'], '静态 IP')
  await item('让程序走它').hover()
  await p.getByRole('menuitem', { name: 'Discord' }).click()
  await p.waitForFunction(() => !document.querySelector('[role="menu"]'))
  await settle(p)
  await h.mustSee('Discord', EXIT.static, '右键让它走静态 IP')

  await h.open('测试机场')
  const node = p.locator(`[data-node="${NODES[2]}"]`)
  await h.menu(node, ['固定用它', '测这个节点', '复制名字'], '节点')
  await item('测这个节点').click()
  await node.getByText('ms').waitFor({ timeout: 20000 })
  await node.click({ button: 'right' })
  await item('固定用它').click()
  await node.getByText('在用').waitFor({ timeout: 20000 })

  await h.open('Claude Code')
  for (const [node, want] of [
    ['program', '改名'],
    ['node', '更新订阅'],
    ['static', '改地址和密码'],
    ['exit', '复制 IP'],
  ]) {
    await h.menu(p.locator(`[data-chain-node="${node}"]`), [want], `线路图的「${node}」`)
    await h.close()
  }
  // 空白处给「添加」；输入框里留浏览器自己的菜单
  await h.menu(p.locator('[data-app-proxy-programs]'), ['添加程序', '添加静态 IP', '添加订阅'], '列表空白处', {
    position: { x: 200, y: 12 },
  })
  await h.close()
  await p.getByRole('textbox', { name: '搜网站' }).click({ button: 'right' })
  if (await p.getByRole('menu').count()) errors.push('输入框里不该弹页面自己的菜单')
  await p.keyboard.press('Escape')
}

/** 连接：断开一条、全部断开、清空记录 */
async function connections({ p, h, check, settle, errors }) {
  const { button, item } = h
  const port = (await h.program('Claude Code')).port
  const hold = () => viaSocks(port, 'stream.example', { path: '/slow', timeoutMs: 40000 })
  const live = p.locator('[data-app-proxy-conns="live"]').getByText('stream.example:80')
  for (const how of ['按钮', '右键', '全部']) {
    const at = Date.now()
    const open = hold()
    await live.waitFor({ timeout: 15000 })
    if (how === '全部') await button('全部断开，程序会自己重连').click()
    else if (how === '右键') {
      await h.menu(live, ['复制网址', '断开这一条', '全部断开'], '连接')
      await item('断开这一条').click()
    } else {
      await live.hover()
      await button('断开这一条').click()
    }
    await open
    if (Date.now() - at > 20000) errors.push(`${how}断开：连接还开着`)
    await live.waitFor({ state: 'detached', timeout: 10000 })
  }
  await p.getByRole('tab', { name: /最近断开/ }).click()
  await p.locator('[data-app-proxy-conns="closed"]').getByText('stream.example:80').waitFor({ timeout: 10000 })
  await settle(p)
  await check(p, '程序走代理-最近断开', ['stream.example:80'])
  await button('清空这张表').click()
  await p.locator('[data-app-proxy-conns="closed"]').getByText('stream.example:80').waitFor({ state: 'detached' })
  await button('清空记录').click()
  await p.getByText('还没有记录').waitFor({ timeout: 10000 })
}

/** 程序文件：同名的没归名单管、文件不在了 */
async function files({ p, h, check, settle, errors }) {
  const { button, dialog } = h
  const notice = (kind) => p.locator(`[data-app-proxy-notice="${kind}"]`)
  /** 打开页面时会看一次文件，一分钟内不重复看；动一下名单马上再看 */
  const look = async () => {
    const a = await h.program('Claude Code')
    await p.evaluate(() => 0)
    await h.put(`/tools/app-proxy/programs/${a.id}`, { children: a.children })
  }
  apps.set({ running: [{ exe: STRAY, name: 'Claude' }] })
  await look()
  await notice('strays').waitFor({ timeout: 10000 })
  await settle(p)
  await check(p, '程序走代理-同名的没走代理', ['还有 1 个 claude.exe 正在运行，不在名单里', STRAY, '也加进名单'])
  await button('不用管').click()
  await notice('strays').waitFor({ state: 'detached', timeout: 10000 })

  apps.set({ gone: [CLAUDE] })
  await look()
  await notice('missing').waitFor({ timeout: 10000 })
  await settle(p)
  await check(p, '程序走代理-程序文件不在了', [
    '1 个程序的文件找不到了',
    '找不到这个程序文件了',
    '找不到程序文件',
    '从名单移除',
  ])
  await button('换程序文件').click()
  const picker = p.locator('[data-app-proxy-picker]')
  await picker.getByRole('tab', { name: '浏览文件' }).click()
  await picker.getByRole('textbox', { name: '程序的完整路径' }).fill('D:\\new\\claude.exe')
  await button('加上', picker).click()
  await check(p, '程序走代理-换程序文件', ['给「Claude Code」换程序文件', '现在是', '换上'])
  await button('换上', dialog()).click()
  await dialog().waitFor({ state: 'detached', timeout: 20000 })
  await notice('missing').waitFor({ state: 'detached', timeout: 10000 })
  if ((await h.program('Claude Code')).exe !== 'D:\\new\\claude.exe') errors.push('换程序文件：没换上')
  await h.mustSee('Claude Code', EXIT.static, '换了程序文件')
}

/** 在别的页面上：走不了代理时弹提示，点「查看」回到这里；恢复了提示收掉 */
async function alerts({ p, h, base, check, settle, errors }) {
  await p.goto(base + '#/settings')
  await settle(p)
  await lab.stop('static')
  const { proxies } = (await h.overview()).config
  await h.post(`/tools/app-proxy/proxies/${proxies.find((x) => x.name === '家里的 IP').id}/check`, { node: '' })
  const toast = p.locator('[data-sonner-toast]', { hasText: '走不了代理' })
  await toast.waitFor({ timeout: 30000 })
  await settle(p)
  await check(p, '程序走代理-别的页面上的提醒', ['Claude Code', '走不了代理', '查看'])
  await toast.getByRole('button', { name: '查看' }).click()
  await p.locator('[data-app-proxy-program]').waitFor({ timeout: 10000 })
  await lab.start('static')
  await h.open('Claude Code')
  await h.button('现在重试').click()
  await h.state('on')
  await toast.waitFor({ state: 'detached', timeout: 10000 }).catch(() => errors.push('恢复了，提示没收掉'))
}

/** 移除程序、删代理：行上的按钮、页头的按钮都直接看得到 */
async function removals({ p, h, check, settle, errors }) {
  const { button, dialog, row } = h
  await row('Discord').hover()
  await settle(p)
  await check(p, '程序走代理-行上的移除按钮', ['Discord'])
  await button('把「Discord」从名单移除').click()
  await button('取消', dialog()).click()
  if (!(await row('Discord').count())) errors.push('移除：点了取消还是移了')
  await row('Discord').hover()
  await button('把「Discord」从名单移除').click()
  await button('移除', dialog()).click()
  await row('Discord').waitFor({ state: 'detached', timeout: 20000 })

  await h.open('浏览器')
  await button('移除').click()
  await button('移除', dialog()).click()
  await row('浏览器').waitFor({ state: 'detached', timeout: 20000 })
  const left = (await h.overview()).config.programs.map((a) => a.name)
  if (left.join() !== 'Claude Code') errors.push(`移除两个之后应该只剩 Claude Code，实际是 ${left}`)

  await h.open('家里的 IP')
  await button('删除').click()
  await check(p, '程序走代理-删掉在用的静态IP', ['Claude Code 走它', '不会改成直接上网'])
  await button('删除', dialog()).click()
  await row('家里的 IP').waitFor({ state: 'detached', timeout: 20000 })
}

await runRealShard(
  import.meta.filename,
  async ({ base, page, check, errors, settle, api }) => {
    // 名单和订阅直接经接口备好：从界面加一遍在 17-app-proxy 里走过了
    await api.call('POST', '/tools/app-proxy/subs', { url: lab.subUrl, name: '' })
    const p = await page({ width: 1440, height: 900 })
    const h = helpers({ p, api, errors, settle })
    h.put = (url, body) => api.call('PUT', url, body)
    h.post = (url, body) => api.call('POST', url, body)
    const x = { p, h, base, check, errors, settle }
    await p.goto(base + '#/tools/app-proxy')
    await oldComponent(x)
    await api.call('POST', '/tools/app-proxy/programs', {
      via: '',
      items: [
        { name: 'Claude Code', exe: CLAUDE, cli: '' },
        { name: 'Google Chrome', exe: CHROME, cli: '' },
        { name: 'Discord', exe: DISCORD, cli: '' },
      ],
    })
    await p.reload()
    await h.row('Claude Code').waitFor({ timeout: 20000 })
    await routeNotes(x)
    await addStatics(x)
    await menus(x)
    await connections(x)
    await files(x)
    await alerts(x)
    // 触屏上没有「鼠标移上来」：行上的按钮一直在，不横向溢出
    const m = await page({ width: 390, height: 844 }, { isMobile: true, hasTouch: true })
    await m.goto(base + '#/tools/app-proxy')
    await m.locator('[data-app-proxy-program]').waitFor({ timeout: 20000 })
    await settle(m)
    await check(m, '程序走代理-手机上的列表', ['添加静态 IP', '添加程序'])
    await removals(x)
  },
  {
    env: {
      ...lab.env,
      HTTPS_PROXY: `http://${POINTED}`,
      https_proxy: '',
      HTTP_PROXY: '',
      http_proxy: '',
      AGENT_PANEL_MIHOMO: await testKernel(),
      AGENT_PANEL_APP_CAPTURE: 'fake-old',
      AGENT_PANEL_FAKE_APPS: apps.file,
    },
  },
)
await lab.close()
