/**
 * 界面检查分片：后台命令的「终止」按钮（运行区那一行、发起它的工具行、命令行窗口），和要确认的后台命令先弹授权卡。
 *
 * 连真实服务端跑：假 CLI 真的起两条还在跑的后台命令（一条编译、一条测试），发起它们的 run_background 行也在对话里：
 * - 运行区那一行和工具行行尾都有终止按钮，点了马上转圈禁用（重复点不再发请求）；
 * - 终止后那一行从运行区消失，工具行不再转圈、写「用户终止」，对话里多一条推回给 Agent 的「已被用户终止」；
 * - 命令行窗口标题栏在跑的时候有终止，另一条照样能终止；
 * - 交给后台的删除命令先弹「运行命令」卡：拒绝就不跑，勾着「本对话不再询问」允许后，下一条直接跑（server/grants/background.ts）。
 */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { runRealShard } from './harness.mjs'
import { seedDemo } from './seed/load.mjs'
import { backgroundJobs } from './seed/live.mjs'
import { CART_CONVERSATION } from './task-page.mjs'

await runRealShard(import.meta.filename, async (api) => {
  await seedDemo(api.api)
  const { base, check, errors, settle } = api
  const real = api.api
  // 真的起两条能跑很久的后台命令（假 CLI 调 run_background，对话里有发起它们的工具行）
  const cart = (await real.call('GET', '/tasks')).find((x) => x.title.startsWith(CART_CONVERSATION))
  const LONG = 'node -e "setTimeout(()=>{},300000)"'
  const task = await backgroundJobs(real, {
    projectId: cart.projectId,
    agentId: cart.agentId,
    jobs: [
      { name: '编译 SilverPalaceEditor', command: LONG },
      { name: '单元测试', command: LONG },
    ],
  })
  const p = await api.page({ width: 1440, height: 900 })
  await p.goto(`${base}#/projects/${encodeURIComponent(task.projectId)}/${encodeURIComponent(task.id)}`)
  await p
    .locator('#follow-up')
    .waitFor({ timeout: 10000 })
    .catch(() => errors.push('终止：重开对话后没有输入框'))

  const running = p.getByRole('region', { name: '运行中' }).or(p.locator('[aria-label="运行中"]')).first()
  const stops = () => p.getByRole('button', { name: '终止后台命令', exact: true }).filter({ visible: true })
  // 运行区两行 + 工具行两行
  await stops()
    .first()
    .waitFor({ timeout: 8000 })
    .catch(() => errors.push('终止：后台命令行尾没有终止按钮'))
  const before = await stops().count()
  if (before < 4) errors.push(`终止：两条后台命令应该在运行区和工具行各有一个终止按钮，只有 ${before} 个`)
  await check(p, '终止-按钮', ['编译 SilverPalaceEditor'])

  // 点运行区编译那一行的终止，并马上再点一次：第二次不能再发请求
  await p.evaluate(() => {
    const w = window
    const orig = w.fetch
    w.__stopHits = 0
    w.fetch = (...a) => {
      if (String(a[0]).includes('/jobs/') && String(a[0]).endsWith('/stop')) w.__stopHits++
      return orig(...a)
    }
  })
  const btn = running.getByRole('button', { name: '终止后台命令', exact: true }).first()
  await btn.click()
  await btn.click({ force: true, timeout: 1000 }).catch(() => {})
  await p
    .getByText('已终止后台命令「编译 SilverPalaceEditor」', { exact: false })
    .first()
    .waitFor({ timeout: 5000 })
    .catch(() => errors.push('终止：点了没有提示「已终止后台命令」'))
  const hits = await p.evaluate(() => window.__stopHits)
  if (hits > 1) errors.push(`终止：连点两次发了 ${hits} 次终止请求`)
  // 运行区那一行消失；工具行不再转圈、写「用户终止」
  await p
    .waitForFunction(
      () =>
        ![...document.querySelectorAll('[aria-label="运行中"]')].some((el) =>
          el.textContent?.includes('编译 SilverPalaceEditor'),
        ),
      undefined,
      { timeout: 8000 },
    )
    .catch(() => errors.push('终止：终止后运行区那一行没有消失'))
  // 发起它的那一行（多半折在「过程」里）：接上结果、写「用户终止」，不再等结果
  // 推回是后台交的：等对话里出现那一条再看
  const now = await real
    .waitFor(
      async () => {
        const t = await real.call('GET', `/tasks/${task.id}`)
        return t.messages.some((m) => m.panel === 'background' && m.text.includes('已被用户终止')) ? t : null
      },
      { label: '推回「已被用户终止」', timeout: 10000 },
    )
    .catch(() => real.call('GET', `/tasks/${task.id}`))
  const row = now.messages
    .flatMap((m) => m.tools ?? [])
    .filter((x) => /run_background/.test(`${x.name ?? ''} ${x.label ?? ''}`))
    .map((x) => ({ detail: x.detail, out: x.output ?? '', failed: !!x.failed }))
  if (!row[0]?.out.includes('已被用户终止') || row[0].detail !== '用户终止')
    errors.push(`终止：发起编译的那一行没有接上「已被用户终止」（${JSON.stringify(row[0])}）`)
  if (row[1]?.out.includes('已结束')) errors.push('终止：没终止的单元测试那一行也被收口了')
  // 推回给 Agent 的那一条
  const told = now.messages.some(
    (m) => m.panel === 'background' && m.text.includes('已被用户终止') && m.text.includes('不要自己重新运行'),
  )
  if (!told) errors.push('终止：对话里没有推回给 Agent 的「已被用户终止」')
  const after = await stops().count()
  if (after !== before - 2) errors.push(`终止：终止后编译那两处按钮应该消失（之前 ${before} 个，现在 ${after} 个）`)
  await check(p, '终止-编译已终止')

  // 命令行窗口：点单元测试那一行的标题打开窗口，标题栏有终止；点了以后窗口里的状态变成已停止
  await running.getByText('单元测试', { exact: false }).first().click()
  const dlg = p.getByRole('dialog').last()
  await dlg.waitFor({ timeout: 5000 }).catch(() => errors.push('终止：点标题没有打开命令行窗口'))
  const dlgStop = dlg.getByRole('button', { name: '终止后台命令', exact: true })
  if (!(await dlgStop.count())) errors.push('终止：命令行窗口标题栏没有终止按钮')
  else {
    await check(p, '终止-命令行窗口')
    await dlgStop.click()
    await p
      .waitForFunction(
        () =>
          ![...document.querySelectorAll('[aria-label="运行中"]')].some((el) => el.textContent?.includes('单元测试')),
        undefined,
        { timeout: 8000 },
      )
      .catch(() => errors.push('终止：从命令行窗口终止后运行区那一行没有消失'))
    // 窗口里拉到终态后终止按钮收起
    await dlgStop
      .waitFor({ state: 'detached', timeout: 8000 })
      .catch(() => errors.push('终止：命令结束后窗口里的终止按钮还在'))
    await p.keyboard.press('Escape')
  }
  await settle(p)
  if (await stops().count()) errors.push('终止：两条都终止后还有终止按钮')
  await check(p, '终止-全部终止')

  // 三条都要删目录：第一条拒绝、第二条勾着允许、第三条不再弹卡。看目录在不在，不只看卡片
  const { path: root } = (await real.call('GET', '/projects')).find((x) => x.id === cart.projectId)
  const dirs = ['bg-deny', 'bg-allow', 'bg-after'].map((n) => path.join(root, n))
  for (const d of dirs) mkdirSync(d, { recursive: true })
  const scriptFile = path.join(real.tmp, 'ui-bg-grant.json')
  const calls = dirs.map((d) => ({
    tool: 'run_background',
    args: { name: path.basename(d), command: `rm -rf ${path.basename(d)} && node -e "setTimeout(()=>{},300)"` },
  }))
  writeFileSync(scriptFile, JSON.stringify(calls))
  const asked = await real.call('POST', '/tasks', {
    projectId: cart.projectId,
    mode: 'chat',
    agentId: cart.agentId,
    prompt: `清理完再编译 PANEL_SCRIPT(${scriptFile})`,
  })
  await p.goto(`${base}#/projects/${encodeURIComponent(asked.projectId)}/${encodeURIComponent(asked.id)}`)
  const cardOf = (name) =>
    p
      .getByText(`运行命令：rm -rf ${name}`, { exact: false })
      .first()
      .waitFor({ timeout: 20000 })
      .catch(() => errors.push(`后台授权：删 ${name} 没有弹「运行命令」卡`))
  await cardOf('bg-deny')
  await check(p, '后台授权-命令卡', ['Agent 要在后台跑这条命令（删除文件）', '本对话不再询问'])
  // 「本对话不再询问」默认勾着：按钮要写明会记住，不能还是一个「拒绝」（用户 2026-12-23）
  await p.getByRole('button', { name: '拒绝并记住', exact: true }).first().click()
  await cardOf('bg-allow')
  if (!existsSync(dirs[0])) errors.push('后台授权：点了拒绝，命令还是跑了')
  await p.getByRole('button', { name: '允许', exact: true }).first().click()
  await real
    .waitFor(async () => !existsSync(dirs[1]) && !existsSync(dirs[2]), { label: '允许后命令跑完', timeout: 20000 })
    .catch(() => errors.push('后台授权：勾着允许后，这一条和下一条应该都直接跑'))
  const rules = (await real.call('GET', `/tasks/${asked.id}`)).grants?.rules?.map((g) => g.rule) ?? []
  if (!rules.includes('command:*')) errors.push(`后台授权：没有记下「所有命令」（${JSON.stringify(rules)}）`)
})
