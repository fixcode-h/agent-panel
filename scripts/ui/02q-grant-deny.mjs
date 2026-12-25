/**
 * 界面检查分片：「拒绝并记住」在页面上的一整圈，和「可能是面板的问题」提示行。真服务端 + 假 CLI（ASK_CMD / TOOL_ROWS）。
 * - 勾着拒绝：同一条命令不再弹卡、工具卡上有「按你之前的拒绝处理」，换一条照弹；去掉勾变回「拒绝」「只管这一次」；
 * - 用户说「可以跑了」，Agent 请求放行：卡上写明是哪一条，允许后执行、那条拒绝消失，「放行规则」入口也收起；
 * - 「放行规则」里点「重新问我」后入口收起；只有拒绝时不写「0 条」；
 * - 父对话页上的子对话授权行：窄的时候看得到要允许的是哪条命令；
 * - 自动允许的（只读、不用确认的命令）：对话里和工具卡片上都不标，「放行规则」里列着、翻得到最早那条，点开卡片写着为什么；设置里打开才标；
 * - 面板工具连着失败：手机宽度下长工具名不顶出卡片、导出按钮不压标题；导入来的对话没有导出按钮。
 */
import { readFileSync } from 'node:fs'
import { runRealShard } from './harness.mjs'

await runRealShard(import.meta.filename, async (api) => {
  const { base, check, errors, settle } = api
  const real = api.api
  const { project, A } = await real.setupBase()
  const p = await api.page({ width: 1000, height: 800 })
  const get = (id) => real.call('GET', `/tasks/${id}`)
  const rules = async (id) => (await get(id)).grants?.rules ?? []
  const start = (prompt, more = {}) =>
    real.call('POST', '/tasks', { projectId: project.id, mode: 'chat', agentId: A.id, askUser: false, prompt, ...more })
  const open = (t) => p.goto(`${base}#/projects/${encodeURIComponent(t.projectId)}/${encodeURIComponent(t.id)}`)
  const ask = (...cmds) => `ASK_CMD(${JSON.stringify(cmds)})`
  const idle = (id) =>
    real.waitFor(
      async () => {
        const t = await get(id)
        return !t.requests.length && (t.awaitingUser || (!t.working && t.status !== 'running')) ? t : undefined
      },
      { label: '这一轮说完', timeout: 30000 },
    )
  /** 等某样东西出现（gone 是等它消失），等不到记一条错 */
  const want = (loc, why, gone) =>
    loc
      .first()
      .waitFor({ timeout: 15000, state: gone ? 'detached' : 'visible' })
      .catch(() => errors.push(`拒绝并记住：${why}`))
  const card = p.getByRole('alertdialog')
  const btn = (name) => card.getByRole('button', { name, exact: true })
  const entry = p.getByRole('button', { name: '放行规则', exact: true })
  const CMD = 'rm -rf build/output/win64/shipping'

  // 勾着拒绝，同一条不再问，换一条照弹
  const t = await start(`清理一下 ${ask(CMD, CMD, 'npm publish')}`)
  await open(t)
  await want(card.getByText(CMD), '没有弹授权卡')
  await btn('拒绝并记住').click()
  await want(card.getByText('npm publish'), '拒绝并记住后，另一条命令没有照常弹卡')
  await want(p.locator('[data-grant-badge=denied]'), '同一条命令的工具卡上没有「按你之前的拒绝处理」')
  await check(p, '拒绝并记住-另一条照弹', ['按你之前的拒绝处理', '本对话不再询问'])
  // 最窄的手机宽度：先截的是命令和小标，「运行命令」要写全；「你拒绝了」那行看得到拒绝的是什么、撤销点得到
  await p.setViewportSize({ width: 320, height: 800 })
  await settle(p)
  const narrow = await p.evaluate((cmd) => {
    const out = []
    const verb = document.querySelector('[data-grant-badge=denied]').closest('.group').querySelector('button > span')
    if (verb.scrollWidth > verb.clientWidth + 1) out.push('工具行的动作名被截成半截')
    const line = document.querySelector('[data-grant-decision]')
    const what = [...line.querySelectorAll('span')].findLast((x) => x.textContent.endsWith(cmd))
    if (what.clientWidth < 100) out.push('「你拒绝了」后面看不到是哪一个')
    const undo = line.querySelector('button').getBoundingClientRect()
    if (undo.right > line.getBoundingClientRect().right + 1) out.push('撤销被推出这一行')
    return out
  }, CMD)
  if (narrow.length) errors.push(`拒绝并记住：手机宽度下${narrow.join('、')}`)
  await p.setViewportSize({ width: 1000, height: 800 })
  await card.getByRole('checkbox').click()
  await want(card.getByText('只管这一次', { exact: false }), '去掉勾后没有写「只管这一次」')
  await btn('拒绝').click()
  await idle(t.id)
  await want(entry, '拒绝过以后输入框上方没有「放行规则」')
  const label = (await entry.innerText()).replace(/\s+/g, ' ')
  if (label.includes('0 条') || !label.includes('拒绝 1 条'))
    errors.push(`拒绝并记住：「放行规则」入口写成了「${label}」`)

  // 用户说可以跑了：放行卡写明哪一条，允许后执行，那条拒绝和入口都没了。收尾自检那一轮过去再说，不然这句被它接走
  await p.waitForTimeout(2500)
  await idle(t.id)
  await real.call('POST', `/tasks/${t.id}/messages`, { text: `可以跑了 ${ask(CMD)}` })
  await want(card.getByText(`Agent 请求放行你拒绝过的：${CMD}`), '放行卡的标题没写是哪条命令')
  await check(p, '拒绝并记住-放行卡', ['允许后撤掉那条拒绝'])
  await btn('允许').click()
  await idle(t.id)
  const left = await rules(t.id)
  if (left.length) errors.push(`拒绝并记住：同意放行后那条拒绝还在（${JSON.stringify(left)}）`)
  await want(entry, '那条拒绝没了，「放行规则」入口还在（点开是空的）', true)

  // 点「重新问我」
  const again = await start(`再清一次 ${ask(CMD)}`)
  await open(again)
  // 上面去掉过勾，同一类的卡记得上次没勾
  await card.getByRole('checkbox').click()
  await btn('拒绝并记住').click()
  await idle(again.id)
  await entry.click()
  const pop = p.getByRole('dialog', { name: '放行规则' })
  await want(pop.getByText('拒绝过，不再问'), '「放行规则」里没有列出拒绝过的')
  await check(p, '拒绝并记住-放行规则', [CMD])
  await pop.getByRole('button', { name: '重新问我' }).click()
  await want(entry, '点了「重新问我」，入口没收起', true)
  if ((await rules(again.id)).length) errors.push('拒绝并记住：点了「重新问我」，那条拒绝还在')

  // 自动允许的不标（用户 2026-12-25）：几条命令都没弹卡，对话里看不到「自动允许」，要查时点开卡片、点「放行规则」都有。
  // 一共 10 条：「放行规则」先列最近 8 条，最早的两条点「显示更多」要翻得到
  const logs = Array.from({ length: 8 }, (_, i) => `git log -n ${i + 1}`)
  const auto = await start(`看看改了什么 ${ask('git status --short', 'npm run build', ...logs)}`)
  await open(auto)
  await idle(auto.id)
  const cmdRow = p.locator('.proc-list').getByText('git status --short', { exact: false }).first()
  const seen = () =>
    p.evaluate(
      () => [...document.querySelectorAll('[data-grant-badge], [data-grant-run]')].filter((x) => x.offsetParent).length,
    )
  // 说完以后过程收在一行里，点开才有工具卡片
  await p.getByRole('button', { name: '展开过程' }).first().click()
  await want(cmdRow, '自动允许的命令没有工具卡片')
  if (await seen()) errors.push('自动允许：工具卡片或对话里还标着「自动允许」')
  await check(p, '自动允许-不标', ['git status --short', '自动允许 10 次'])
  await entry.click()
  await want(pop.getByText('git log -n 8'), '「放行规则」里没有列出自动允许的')
  await pop.getByRole('button', { name: '显示更多（还有 2 项）' }).click()
  await want(pop.getByText('git status --short'), '「放行规则」里翻不到最早自动允许的那条')
  await check(p, '自动允许-放行规则', ['git status --short', 'npm run build', '不用确认，自动允许'])
  await p.keyboard.press('Escape')
  // 点命令是开窗口，点动作名才是展开
  const line = p.locator('.proc-list .group').filter({ hasText: 'git status --short' }).first()
  await line.getByRole('button', { name: '运行命令' }).click()
  await want(p.locator('[data-grant-section]'), '点开自动允许的工具卡片，没写为什么放行')
  await check(p, '自动允许-点开卡片', ['只读，不改任何东西，自动允许'])
  // 设置 → 组件里打开后照旧标出来
  const tune = (grantBadge) => real.call('PATCH', '/settings', { appearance: { components: { grantBadge } } })
  await tune({ show: true })
  await want(
    p.locator('[data-grant-badge]').filter({ hasText: '只读，自动允许' }).first(),
    '设置里打开后工具卡片上没有标',
  )
  await check(p, '自动允许-设置里打开', ['不用确认，自动允许'])
  await tune(null)

  // 子对话授权行：右栏开着、窗口不大时命令也要看得到，不能先被截掉
  const kid = await start(`打包前先把上一次的输出清理干净 ${ask(CMD)}`, { parentTaskId: t.id })
  await real.call('PATCH', `/tasks/${kid.id}`, {
    title: '把打包流程里残留的调试符号和上一次的输出全部清理干净再重新出一次包',
  })
  await open(t)
  const row = p.locator(`[data-child-request="${kid.id}"]`)
  await want(row, '父对话页没有子对话的授权行')
  // 手机宽度也一样：子对话的名字很长时先截名字
  for (const width of [420, 1000]) {
    await p.setViewportSize({ width, height: 800 })
    await settle(p)
    const cut = await row.evaluate((el, cmd) => {
      const over = (x) => x.scrollWidth > x.clientWidth + 1 || x.scrollHeight > x.clientHeight + 1
      const line = [...el.querySelectorAll('button')].find((x) => x.textContent.includes(cmd))
      return { cut: !line || [line, ...line.children].some(over), over: el.scrollWidth > el.clientWidth + 1 }
    }, CMD)
    if (cut.cut || cut.over)
      errors.push(`拒绝并记住：${width} 宽时子对话授权行里命令被截掉或顶出去了（${JSON.stringify(cut)}）`)
  }
  await check(p, '拒绝并记住-子对话授权行', [CMD, '拒绝并记住'])
  await row.locator('[data-grant="deny"]').click()
  await want(row, '子对话授权行点了拒绝没有收起', true)
  if (!(await rules(kid.id)).some((g) => g.denied)) errors.push('拒绝并记住：在父对话页上勾着拒绝，子对话没有记住')

  // 面板工具连着没调成：手机宽度、很长的工具名
  const tool = 'a_plugin_tool_with_a_really_long_name_that_never_ends'
  const rows = Array.from({ length: 3 }, () => ({ tool, output: 'fetch failed: connect ECONNREFUSED', failed: true }))
  const fault = await start(`查一下 TOOL_ROWS:${JSON.stringify(rows)}`)
  await p.setViewportSize({ width: 420, height: 800 })
  await open(fault)
  const alert = p.getByRole('alert').filter({ hasText: '可能是面板的问题' })
  await want(alert, '面板工具连着 3 次没调成，没有「可能是面板的问题」')
  await idle(fault.id)
  await settle(p)
  const bad = await p.evaluate((name) => {
    const right = (el) => el.getBoundingClientRect().right
    const out = []
    const el = [...document.querySelectorAll('[role=alert]')].find((x) => x.textContent.includes('可能是面板的问题'))
    const [title, save] = el.querySelectorAll('button')
    const a = title.getBoundingClientRect()
    const b = save.getBoundingClientRect()
    if (b.top < a.bottom - 1 && [...title.children].some((x) => right(x) > b.left + 1)) out.push('导出按钮压在标题上')
    if (b.right > right(el) + 1) out.push('导出按钮顶出提示行')
    for (const v of document.querySelectorAll('span'))
      if (v.textContent === name && v.closest('.group') && right(v) > right(v.closest('.group')) + 1)
        out.push('长工具名顶出工具卡')
    return [...new Set(out)]
  }, tool)
  if (bad.length) errors.push(`面板工具故障：手机宽度下${bad.join('、')}`)
  await check(p, '面板工具故障-手机', ['可能是面板的问题'])
  const saving = p.waitForEvent('download', { timeout: 15000 }).catch(() => null)
  await alert.getByRole('button', { name: '导出对话' }).click()
  const saved = await saving
  if (!saved) return void errors.push('面板工具故障：点「导出对话」没有下载文件')
  // 导入来的只能看：不给导出按钮，点开也不叫人去点它
  const bundle = JSON.parse(readFileSync(await saved.path(), 'utf8'))
  const [copy] = await real.call('POST', '/tasks/import', { projectId: project.id, bundle })
  await open(copy)
  await want(alert, '导入来的对话没有显示那条提示')
  await alert.getByRole('button').first().click()
  await settle(p)
  if ((await alert.innerText()).includes('导出对话')) errors.push('面板工具故障：导入来的对话还让人点「导出对话」')
})
