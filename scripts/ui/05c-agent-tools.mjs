/**
 * 界面检查分片：设置 →「Agent 工具」→「技能」（ADR 0083）：技能目录按来源分组、搜索、开关自动推送，
 * 详情里改条件、「每个对话都带」、恢复默认、最近推送；
 * 工具路由、调用记录页签（ADR 0084；第二期的改道模式、改写的那一行），对话页卡片上实际走的路（含被改道的 rg）和会话栏「技能」。
 * 调用记录、技能推送只在服务端内存里：开头让一个对话真的过一遍网关（改两个 Lua、跑一条 rg，项目设成改道），
 * 记录、推送、改完自动校验、改写都是面板自己算出来的。
 */
import { runRealShard } from './harness.mjs'
import { seedDemo } from './seed/load.mjs'
import { gatewayCalls } from './seed/live.mjs'

await runRealShard(import.meta.filename, async ({ base, page, check, errors, api }) => {
  const db = await seedDemo(api)
  const edit = (file) => ({ tool: 'Edit', input: { file_path: file, old_string: 'a', new_string: 'b' } })
  await gatewayCalls(api, {
    projectId: 'demo-17',
    agentId: db.agents.find((a) => a.cli === 'claude').id,
    title: '背包出售按钮没反应',
    mode: 'enforce',
    calls: [
      edit('Content/Script/UI/Shop.lua'),
      edit('Content/Script/UI/Bag.lua'),
      { tool: 'Bash', input: { command: 'rg -n "OnSellAll" Content/Script' }, show: true },
    ],
  })
  const p = await page({ width: 1440, height: 900 })
  await p.goto(base)
  await p.getByRole('button', { name: '设置' }).first().click()
  await p.getByRole('button', { name: 'Agent 工具', exact: true }).click()
  await check(p, '设置-Agent工具-技能', ['技能', '自带', 'lua-code-style', '单个对话推送上限'])

  // 点一行看详情：条件、最近推送
  await p.locator('[data-skill="lua-code-style"] button').first().click()
  await check(p, '设置-Agent工具-技能详情', ['什么时候推（任意一条对上）', '最近推送', '背包出售按钮没反应'])

  // 搜索：只剩对得上的
  await p.getByPlaceholder('搜索技能').fill('debug')
  if ((await p.locator('[data-skill]').count()) !== 1)
    errors.push('设置-Agent工具：搜 debug 应该只剩 systematic-debugging')
  await p.getByPlaceholder('搜索技能').fill('')

  // 关掉自动推：右边出现「已改」和「恢复默认」，恢复后消失
  await p.getByRole('switch', { name: '自动推 lua-code-style' }).click()
  await check(p, '设置-Agent工具-关掉自动推', ['已改', '恢复默认'])
  await p.getByRole('button', { name: '恢复默认' }).click()
  await p.waitForTimeout(200)
  if (await p.locator('[data-skill-detail] >> text=已改').count())
    errors.push('设置-Agent工具：恢复默认后还标着「已改」')

  // 加一条条件：填好失焦后存下，列表摘要跟着变
  await p.getByRole('button', { name: '加条件' }).click()
  const value = p.getByRole('textbox', { name: '条件的值' }).last()
  await value.fill('**/*.luau')
  await value.blur()
  await check(p, '设置-Agent工具-加条件', ['改 **/*.luau 前'])

  // 每个对话都带：列表行上出现徽标
  await p.getByRole('switch', { name: '每个对话都带' }).click()
  await check(p, '设置-Agent工具-每个对话都带', ['每个对话都带'])
  if (!(await p.locator('[data-skill="lua-code-style"] >> text=每个对话都带').count()))
    errors.push('设置-Agent工具：设成每个对话都带后列表行没有徽标')

  // 工具路由、调用记录两个页签（ADR 0084）和对话页：卡片上实际走的路、会话栏「技能」一行
  await p.getByRole('tab', { name: '工具路由' }).click()
  await check(p, '设置-Agent工具-工具路由', [
    '各 CLI 能做到哪一步',
    '只用面板的 MCP',
    '查找按类型分流',
    'C++ 代码（项目和引擎）',
  ])
  // 一级页签（技能 / 工具路由 / 调用记录）要在「本页小节」（网关、查找……）上面，不能被挤到下面（2026-11-27）
  const top = async (name) => (await p.getByRole('tablist', { name }).boundingBox())?.y ?? -1
  const [pageTabs, toc] = [await top('Agent 工具'), await top('本页小节')]
  if (!(pageTabs >= 0 && toc > pageTabs))
    errors.push(`设置-Agent工具：一级页签应在本页小节上面（${pageTabs} / ${toc}）`)
  // 点小节跳过去，一级页签还在、还是工具路由
  await p.getByRole('tablist', { name: '本页小节' }).getByRole('tab', { name: '各 CLI 能做到哪一步' }).click()
  await p.waitForTimeout(400)
  if ((await p.getByRole('tab', { name: '工具路由', selected: true }).count()) !== 1)
    errors.push('设置-Agent工具：点本页小节后一级页签不在了或换了页')
  // 改道（ADR 0084 第二期）能选了：选上后说明换成改道的，再换回观察（默认）
  await p.getByRole('combobox', { name: '网关模式' }).click()
  await p.getByRole('option', { name: '改道', exact: true }).click()
  await check(p, '设置-Agent工具-改道模式', ['结果是面板和原命令的并集'])
  await p.getByRole('combobox', { name: '网关模式' }).click()
  await p.getByRole('option', { name: '观察（只记录）' }).click()
  // 按项目设网关模式（2026-11-26）：选了项目才有这一行，单独设成改道后再换回跟随全局
  await check(p, '设置-Agent工具-项目模式', ['这个项目的模式', '改道能接'])
  await p.getByRole('combobox', { name: '这个项目的模式' }).click()
  await p.getByRole('option', { name: '改道', exact: true }).click()
  await p.waitForTimeout(200)
  if (!(await p.getByRole('combobox', { name: '这个项目的模式' }).textContent())?.includes('改道'))
    errors.push('设置-Agent工具：这个项目的模式选了改道没有存下')
  await p.getByRole('combobox', { name: '这个项目的模式' }).click()
  await p.getByRole('option', { name: '跟随全局' }).click()
  if (!(await p.locator('[data-takeover="claude"] >> text=改写').count()))
    errors.push('设置-Agent工具：各 CLI 那一组没列出 Claude Code 的接管能力')
  await p.getByRole('tab', { name: '调用记录' }).click()
  await check(p, '设置-Agent工具-调用记录', ['网关自身耗时', '实际走的', '面板改走 find'])
  // 改完 Lua 面板自动检查的那一行（ADR 0086）：点开看查了哪些文件
  const verifyRow = p.getByText('校验 · lua-check · 1 处报错').first()
  if (!(await verifyRow.count())) errors.push('调用记录：没有改完 Lua 自动校验的那一行')
  else {
    await verifyRow.click()
    await check(p, '设置-Agent工具-校验行', ['面板自己跑（改完自动校验）', '2 个文件', 'Content/Script/UI/Shop.lua'])
  }
  // 被改写的那一行点开：改写成什么、面板走过的路
  await p.locator('tr', { hasText: 'rg -n "OnSellAll"' }).first().click()
  // 这一行在表格最下面：滚到展开的详情，截图里才看得到改写和路由
  await p.getByText('面板把 rg -n').first().scrollIntoViewIfNeeded()
  await check(p, '设置-Agent工具-改写详情', ['改写成', 'agent-panel-takeover', '面板把 rg -n'])
  await p.keyboard.press('Escape')

  await p.getByText('背包出售按钮没反应').first().click()
  // 这一轮已经答完，过程收成一行：展开才看得到工具卡片
  await p.getByRole('button', { name: '展开过程' }).first().click()
  await p
    .locator('[data-route-badge]')
    .first()
    .waitFor({ timeout: 5000 })
    .catch(() => errors.push('对话页：查找卡片上没有实际走的路'))
  if (!(await p.locator('[data-route-badge]', { hasText: '面板改走 find' }).count()))
    errors.push('对话页：被改道的 rg 卡片上没有「面板改走 find」')
  const skills = p.locator('[data-session-skills]')
  await skills.locator('button').first().click()
  await check(p, '对话-会话栏技能', ['推过', 'lua-code-style'])
})
