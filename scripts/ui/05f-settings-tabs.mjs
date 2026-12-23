/**
 * 界面检查分片：两个标签页交叉改设置（设置只提交改动的字段，shared/setting-fields/patch.ts）。
 * 以前是整份覆盖保存：另一页手上是旧的一份时，随便改一项就把这一页刚改的设置改回去，没有提示。
 * ① 早就开着的那一页改别的项，不带走这一页刚改的；② 开着的设置窗口跟着别处的改动变；
 * ③ 正在填、还没保存的输入不被冲掉，填完以它为准；④ 恢复默认（删掉一个键）也只删自己那一个；
 * ⑤ 别处换了界面语言：开着的页面不自己重新加载（没保存的弹窗会没掉），由用户点提示再换。
 */
import { runRealShard } from './harness.mjs'

await runRealShard(import.meta.filename, async ({ base, page, check, errors, api }) => {
  await api.setupBase()
  const get = () => api.call('GET', '/settings')
  /** 等服务端存着的设置满足条件：自动保存停 0.4 秒才发，CI 上更慢 */
  const saved = async (what, ok) => {
    const until = Date.now() + 8000
    while (Date.now() < until) {
      if (ok(await get())) return true
      await new Promise((r) => setTimeout(r, 150))
    }
    errors.push(`两个标签页：${what}`)
    return false
  }
  const a = await page({ width: 1280, height: 860 })
  await a.goto(base)
  // 同一个浏览器上下文：和用户开两个标签页一样，共用 localStorage
  const b = await a.context().newPage()
  b.on('pageerror', (e) => errors.push(`页面出错（另一页）：${e.message}`))
  await b.goto(base)
  const openSettings = async (p) => {
    await p.bringToFront()
    await p.getByRole('button', { name: '设置' }).first().click()
    await p.getByRole('switch', { name: '启动后打开浏览器' }).waitFor({ timeout: 15000 })
  }
  await b.getByRole('button', { name: '设置' }).first().waitFor({ timeout: 15000 })
  const flip = async (p, name) => {
    await p.bringToFront()
    await p.getByRole('switch', { name }).click()
  }
  /** 等另一页上的控件变成这样：只看那个控件，不看整页文字 */
  const shows = (p, loc, attr, value, why) =>
    loc(p)
      .and(p.locator(`[${attr}="${value}"]`))
      .waitFor({ timeout: 8000 })
      .catch(() => errors.push(`两个标签页：${why}`))
  const sw = (name) => (p) => p.getByRole('switch', { name })

  // ① A 改完，B（一直开着、手上是旧的一份）改另一项：两项都留着
  const before = await get()
  await openSettings(a)
  await flip(a, '启动后打开浏览器')
  await saved('A 页的「启动后打开浏览器」没有保存', (s) => s.openBrowser === !before.openBrowser)
  await openSettings(b)
  await flip(b, '新会话默认开启提问')
  await saved('B 页的「默认允许提问」没有保存', (s) => s.askUserDefault === !before.askUserDefault)
  if ((await get()).openBrowser === before.openBrowser)
    errors.push('两个标签页：B 页改了别的项，A 页刚改的「启动后打开浏览器」被改了回去')
  await check(b, '两页交叉改-都留着', ['启动后打开浏览器'])

  // ② 两页的设置窗口都开着：A 改了，B 不用动就跟着变
  await flip(a, '诊断报告显示作者')
  await shows(
    b,
    sw('诊断报告显示作者'),
    'aria-checked',
    String(!before.bugAuthor),
    'A 页改了，B 页开着的设置窗口没有跟着变',
  )

  // ③ B 正在填（清空了、还没填完，不会保存），A 改同一项和另一项：B 的输入还在，另一项跟着变；填完以 B 的为准
  const limit = b.getByLabel('同时运行的后台命令')
  await b.bringToFront()
  await limit.fill('')
  await a.bringToFront()
  await a.getByLabel('同时运行的后台命令').fill('8')
  await a.getByLabel('称呼').fill('小明')
  await saved('A 页的两项没有保存', (s) => s.backgroundLimit === 8 && s.userName === '小明')
  await b
    .waitForFunction(() => document.querySelector('[aria-label="称呼"]')?.value === '小明', null, { timeout: 8000 })
    .catch(() => errors.push('两个标签页：B 页没在改的「称呼」没有跟着变'))
  if ((await limit.inputValue()) !== '') errors.push('两个标签页：B 页正在填的后台命令数被 A 页的改动冲掉了')
  await b.bringToFront()
  await limit.fill('12')
  await saved('B 页填完的后台命令数没有保存', (s) => s.backgroundLimit === 12)
  if ((await get()).userName !== '小明') errors.push('两个标签页：B 页保存后台命令数时把「称呼」改了回去')
  await check(b, '两页交叉改-草稿留着', ['后台命令并发'])

  // ④ 恢复默认是把一个键删掉：外观里存「只存改过的项」，删不掉就恢复不了
  await a.bringToFront()
  await a.getByRole('dialog').getByRole('button', { name: '正文排版', exact: true }).first().click()
  const line = a.getByRole('dialog').getByRole('slider').first()
  await line.focus()
  await line.press('ArrowRight')
  await saved('Markdown 样式没有保存', (s) => Object.keys(s.appearance.markdown).length > 0)
  await flip(b, '开发者模式')
  await saved('B 页的「开发者模式」没有保存', (s) => s.developerMode === !before.developerMode)
  if (!Object.keys((await get()).appearance.markdown).length)
    errors.push('两个标签页：B 页改了别的项，A 页刚改的 Markdown 样式被改了回去')
  await a.bringToFront()
  await a.getByRole('button', { name: '全部恢复默认' }).first().click()
  await a.getByRole('dialog').last().getByRole('button', { name: '恢复默认', exact: true }).click()
  await saved('Markdown 样式恢复默认没有保存', (s) => !Object.keys(s.appearance.markdown).length)
  if ((await get()).developerMode === before.developerMode)
    errors.push('两个标签页：A 页恢复默认时把 B 页的「开发者模式」改了回去')
  await check(a, '两页交叉改-恢复默认', [])

  // ⑤ B 页项目设置里的名字改到一半，别处（Agent、另一个浏览器）换了界面语言：改到一半的还在，点了提示才重新加载
  await b.bringToFront()
  await b.keyboard.press('Escape')
  await b.locator('[data-sidebar]').getByRole('button', { name: '项目设置' }).first().click()
  const dialog = b.getByRole('dialog')
  await dialog.getByRole('button', { name: '常规', exact: true }).click()
  const name = dialog.locator('input[type=text], input:not([type])').first()
  await name.fill('改到一半的名字')
  await api.call('PATCH', '/settings', { language: 'en' })
  const reload = b.getByRole('button', { name: '重新加载', exact: true })
  await reload.waitFor({ timeout: 8000 }).catch(() => errors.push('两个标签页：别处换了界面语言，B 页没有提示'))
  if ((await name.inputValue({ timeout: 1000 }).catch(() => '')) !== '改到一半的名字')
    errors.push('两个标签页：别处换了界面语言，B 页没保存的项目设置没了')
  await check(b, '两页交叉改-换语言提示', ['界面语言改了，重新加载后这个页面换成新的语言'])
  await reload.click()
  await b
    .getByRole('button', { name: 'Settings', exact: true })
    .first()
    .waitFor({ timeout: 15000 })
    .catch(() => errors.push('两个标签页：点了「重新加载」，B 页的界面语言没有换'))
})
