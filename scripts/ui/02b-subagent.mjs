/**
 * 界面检查分片：任务页的子对话：独立分支环境弹窗、已归档的子对话、子对话面板与文件覆盖、
 * 运行视图、点「解决」收口计划、运行区里的工作流任务。
 *
 * 和其他分片并行跑：每个分片自己起服务端、开浏览器，预置数据各自从头装（见 harness.mjs）。
 * 总入口 scripts/ui-check.mjs 并行跑全部分片并汇总。
 * 任务页按主题拆成 02 / 02b / 02c 三片：三片都用 scripts/ui/task-page.mjs 的同一个开场进入，
 * 各片自己重建前置状态，不依赖别的分片先跑过，任意顺序都能跑。
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { runRealShard } from './harness.mjs'
import { childStageConfirm } from './seed/live.mjs'
import { patchData, readData, seedDemo, writeData } from './seed/load.mjs'
import { childView, closeChildTab, openCartTask, patchDemoOnce, taskPageHelpers } from './task-page.mjs'

await runRealShard(import.meta.filename, async (api) => {
  await seedDemo(api.api)
  const { base, page, check, errors, settle } = api
  const p = await openCartTask(api)
  const { backToTask, pinHeader } = taskPageHelpers(p, api)

  // 分诊并进派单行（设计稿：回复折叠与派单行重设计 §4）：不再有单独的分诊卡片；
  // 子任务做完了派单行也留在原位不折（用户 2026-11-09 要求），第二行带着分诊的「理解」
  {
    if (await p.locator('[data-route-card]').count()) errors.push('派单行：还画着旧的分诊卡片')
    if (await p.getByRole('button', { name: /派出 \d+ 个子任务/ }).count())
      errors.push('派单行：做完的子任务又被收进了折叠（折叠行里写着「派出 n 个子任务」）')
    const row = p.locator('.reply-body [data-dispatch="subtask"]').filter({ hasText: '核对角标的订阅时机' })
    if (!(await row.count())) errors.push('派单行：做完的子任务没有留在原位')
    else {
      if ((await row.first().getAttribute('data-dispatch-status')) !== 'done')
        errors.push('派单行：做完的子任务行尾没有写「已完成」')
      if (!(await row.first().getByText('加购后角标数字不变').count())) errors.push('派单行：第二行没有分诊的「理解」')
      if (await row.first().getByRole('button', { name: '改为就地处理' }).count())
        errors.push('派单行：改派按钮还常驻在行上，应该收进 ⋯ 菜单')
      await row.first().scrollIntoViewIfNeeded()
      await check(p, '派单行-做完不折', ['派子任务', '加购后角标数字不变'])
    }
  }

  // 父对话里子对话结果的卡片：标题链到子对话，点了在右栏打开它并滚到它的详细总结；
  // 子对话里的总结照普通 Markdown 显示（标题、分段），不画成卡片
  {
    const link = p.locator('.md-card-link').first()
    if (!(await link.count())) errors.push('子对话结果卡片：父对话里没有链到子对话的卡片标题')
    else {
      await link.click()
      const head = childView(p).locator('[data-summary-flash]')
      await head.waitFor({ timeout: 5000 }).catch(() => errors.push('子对话结果卡片：点标题后没有定位到子对话的总结'))
      // 跳转在面板打开后的几帧里对齐，等它停下再量
      await p.waitForTimeout(600)
      const r = await p.evaluate(() => {
        const v = document.querySelector('[data-child-view]')
        const sc = v?.querySelector('[data-conversation-scroll]')
        const h = v?.querySelector('[data-summary-flash]')
        if (!sc || !h) return null
        const cover = sc.querySelector('[data-reply-head="sticky"]')?.offsetHeight ?? 0
        return {
          tag: h.tagName,
          off: Math.round(h.getBoundingClientRect().top - sc.getBoundingClientRect().top - cover),
          cards: v.querySelectorAll('.md-card').length,
        }
      })
      if (r && r.tag !== 'H2') errors.push(`子对话结果卡片：子对话的总结标题应是普通的二级标题，实际是 ${r.tag}`)
      if (r && (r.off < 0 || r.off > 24)) errors.push(`子对话结果卡片：总结标题没停在面板顶上（离顶 ${r.off}px）`)
      if (r?.cards) errors.push('子对话结果卡片：子对话里的总结不该画成卡片')
      await check(p, '子对话结果卡片-跳到总结', ['问题', '修改方案'])
      await closeChildTab(p).click()
    }
  }

  // 环境弹窗里的「独立分支」：父对话在最前、其余按创建时间从早到晚（演示数据的创建顺序和时间故意不一致）；
  // 点中间那行在右栏打开对应子对话，合并/删除按钮各管各的，父对话自己那行点不了
  {
    const env = p.locator('button[aria-label="环境"]').first()
    /** 右栏是不是开着子对话 */
    const paneOpen = () => childView(p).count()
    const openEnv = async () => {
      const shown = p.getByText('独立分支', { exact: true }).first()
      // 取消删除确认后弹层可能还开着，再点一次会把它收起来
      if (!(await shown.isVisible().catch(() => false))) await env.click()
      await shown.waitFor({ timeout: 5000 })
    }
    const closeEnv = async () => {
      await p.keyboard.press('Escape')
      await p
        .getByText('独立分支', { exact: true })
        .first()
        .waitFor({ state: 'detached', timeout: 3000 })
        .catch(() => {})
    }
    /** 某一组里各行的文字、能不能点、鼠标形状（分组见 data-worktree-group） */
    const rowsIn = (group) =>
      p.evaluate(
        (g) =>
          [...document.querySelectorAll(`[data-worktree-group="${g}"] [data-worktree-row]`)].map((el) => {
            const open = el.querySelector('button[aria-label^="在右栏打开子对话"]')
            return {
              text: (el.innerText || '').replace(/\s+/g, ' ').trim(),
              clickable: !!open,
              cursor: open ? getComputedStyle(open).cursor : getComputedStyle(el).cursor,
            }
          }),
        group,
      )
    // 按删除与否分两组：未删除（父对话 + 两个还在的，创建时间从早到晚是 ESLint → Git+worktree）、
    // 已删除（已合回 main 的那条）
    const liveKids = ['整理 ESLint 规则', 'Git+worktree 不再提示文件撞车']
    const removedKids = ['修侧栏时间显示']
    const checkOrder = async (where) => {
      const live = await rowsIn('live')
      if (live.length !== liveKids.length + 1) {
        errors.push(`独立分支（${where}）：未删除组列出 ${live.length} 行，应该有父对话 + ${liveKids.length} 个`)
      } else {
        if (!live[0].text.includes('agent-panel/cart-badge') || live[0].clickable)
          errors.push(`独立分支（${where}）：未删除组第一行不是父对话自己（${JSON.stringify(live[0])}）`)
        if (live.slice(1).some((x) => !x.clickable)) errors.push(`独立分支（${where}）：子对话行不是可点按钮`)
        if (live.slice(1).some((x) => x.cursor !== 'pointer'))
          errors.push(`独立分支（${where}）：子对话行的鼠标不是手型`)
        const got = liveKids.map((title) => live.slice(1).findIndex((x) => x.text.includes(title)))
        if (got.some((i) => i < 0) || got.join(',') !== '0,1')
          errors.push(`独立分支（${where}）：未删除组没有按创建时间升序（${got.join(',')}）`)
      }
      const removed = await rowsIn('removed')
      if (removed.length !== removedKids.length)
        errors.push(`独立分支（${where}）：已删除组列出 ${removed.length} 行，应该有 ${removedKids.length} 个`)
      else if (!removed[0].text.includes(removedKids[0]))
        errors.push(`独立分支（${where}）：已删除组里没有已合并的那条（${JSON.stringify(removed[0])}）`)
    }
    await openEnv()
    await check(p, '独立分支-计数', ['3 个没合并'])
    // 用户在终端里自己合回分支，面板收不到通知：切回这个页面时要重新问一次，不然「撤销」一直留着
    {
      const again = p
        .waitForRequest((r) => /\/tasks\/[^/]+\/worktrees$/.test(r.url()), { timeout: 5000 })
        .then(() => true)
        .catch(() => false)
      await p.evaluate(() => window.dispatchEvent(new Event('focus')))
      if (!(await again)) errors.push('独立分支：切回页面时没有重新读分支合没合回')
    }
    await checkOrder('排序')
    await check(p, '独立分支-顺序')
    // 右键菜单：行里右键能开菜单，菜单里有打开对话 / 合并 / AI 合并 / 复制 / 删除；
    // 正在执行、已经删掉的项合并和删除都不能用，而且要把原因真的送到用户眼前（title + 点了 toast）
    const menuOf = async (title, group = 'live') => {
      await p
        .locator(`[data-worktree-group="${group}"] [data-worktree-row]`)
        .filter({ hasText: title })
        .click({ button: 'right' })
      const menu = p.locator('[data-radix-menu-content], [role="menu"]').first()
      const shown = await menu.waitFor({ timeout: 5000 }).then(
        () => true,
        () => false,
      )
      if (!shown) errors.push(`独立分支：在「${title}」那行右键没有弹出菜单`)
      return menu
    }
    const closeMenu = async () => {
      // 点过菜单项之后 Radix 已经自己收起来了，这时再按 Esc 会落到下面的环境弹窗上把它关掉，
      // 后面的用例就找不到行了；所以先看菜单还在不在，开着才按 Esc
      const menu = p.locator('[data-radix-menu-content], [role="menu"]').first()
      if (!(await menu.isVisible().catch(() => false))) return
      await p.keyboard.press('Escape')
      await menu.waitFor({ state: 'detached', timeout: 3000 }).catch(() => {})
    }
    // 不能用时用 aria-disabled 而不是真 disabled：真 disabled 会被 pointer-events-none 挡掉，
    // 鼠标悬不上去、title 的原因根本看不到（评审 R2）。这里断言的就是「悬得到 + 有原因 + 真的置灰了」
    const unavailable = async (item) =>
      (await item.getAttribute('aria-disabled')) === 'true' &&
      (await item.getAttribute('title'))?.length > 0 &&
      (await item.evaluate(
        (el) => getComputedStyle(el).pointerEvents !== 'none' && Number(getComputedStyle(el).opacity) < 1,
      ))
    {
      // 这一条还在执行（working）：菜单项要列全，合并和删除不能用并写原因
      const menu = await menuOf('Git+worktree 不再提示文件撞车')
      const names = ['打开对话', '合并到原分支', '用 AI 合并', '复制分支名', '复制路径', '删除独立分支']
      for (const name of names)
        if (!(await menu.getByRole('menuitem', { name, exact: true }).count()))
          errors.push(`独立分支：右键菜单里没有「${name}」`)
      const del = menu.getByRole('menuitem', { name: '删除独立分支', exact: true })
      const merge = menu.getByRole('menuitem', { name: '合并到原分支', exact: true })
      if (!(await unavailable(del))) errors.push('独立分支：正在执行的项在右键菜单里能删除（或缺原因 / 悬不上）')
      if (!(await unavailable(merge))) errors.push('独立分支：正在执行的项在右键菜单里能合并（或缺原因 / 悬不上）')
      // 菜单还开着时截图：人工核对菜单项、图标和置灰效果
      await check(p, '独立分支-右键菜单')
      await closeMenu()
    }
    // 已删除的项：后端 discard 只认 active（server/tasks/index.ts 的 isolated），点了必被拒，
    // 所以菜单里的删除必须也是不可用（评审 R1：行内按钮早就隐藏，菜单却可点就两边不一致了）
    {
      const menu = await menuOf('修侧栏时间显示', 'removed')
      const del = menu.getByRole('menuitem', { name: '删除独立分支', exact: true })
      const merge = menu.getByRole('menuitem', { name: '合并到原分支', exact: true })
      if (!(await unavailable(del))) errors.push('独立分支：已删除的项在右键菜单里还能删除（后端会拒）')
      if (!(await unavailable(merge))) errors.push('独立分支：已删除的项在右键菜单里还能合并')
      // 点了要把原因 toast 出来，而不是静默无反应。
      // force: true —— Playwright 的 actionability 检查会把 aria-disabled 当成不可点，
      // 而真实鼠标是可以点到的（上面已经断言 pointer-events 不是 none），这里要的正是那个点击
      await del.click({ force: true })
      const told = await p
        .getByText('这个分支已经删除了')
        .first()
        .waitFor({ timeout: 3000 })
        .then(
          () => true,
          () => false,
        )
      if (!told) errors.push('独立分支：点不可用的删除菜单项没有提示原因')
      await closeMenu()
    }
    await check(p, '独立分支-已删除不可操作')
    // 右键菜单里的合并、删除和行内按钮走同一套逻辑：点删除就弹删除确认（不连带开对话）
    {
      const menu = await menuOf('整理 ESLint 规则')
      const del = menu.getByRole('menuitem', { name: '删除独立分支', exact: true })
      if ((await del.getAttribute('aria-disabled')) === 'true')
        errors.push('独立分支：没在执行、没合并的项在右键菜单里不能删除')
      else {
        await del.click()
        const ok = await p
          .getByText('删除独立分支 agent-panel/eslint-rules？')
          .waitFor({ timeout: 5000 })
          .then(
            () => true,
            () => false,
          )
        if (!ok) errors.push('独立分支：从右键菜单点删除没有弹出确认框')
        else {
          if (await paneOpen()) errors.push('独立分支：从右键菜单点删除把对话也打开了')
          await p.getByRole('button', { name: '取消' }).last().click()
          await p
            .getByText('删除独立分支 agent-panel/eslint-rules？')
            .waitFor({ state: 'detached', timeout: 3000 })
            .catch(() => {})
        }
      }
    }
    await check(p, '独立分支-右键删除确认')
    // 父对话自己那行点了不打开任何对话
    await p.locator('[data-worktree-row]').first().click()
    if (await paneOpen()) errors.push('独立分支：点父对话自己那行打开了对话面板')
    // 点删除按钮不会连带打开对话：弹的是删除确认，右栏保持原样
    const row = p.locator('[data-worktree-row]').filter({ hasText: '整理 ESLint 规则' })
    await row.getByRole('button', { name: '删除独立分支' }).click()
    const asked = p
      .getByText('删除独立分支 agent-panel/eslint-rules？')
      .waitFor({ timeout: 5000 })
      .then(
        () => true,
        () => false,
      )
    if (!(await asked)) errors.push('独立分支：点删除按钮没有弹出确认框')
    else {
      if (await paneOpen()) errors.push('独立分支：点删除按钮把对话也打开了')
      await p.getByRole('button', { name: '取消' }).last().click()
      await p
        .getByText('删除独立分支 agent-panel/eslint-rules？')
        .waitFor({ state: 'detached', timeout: 3000 })
        .catch(() => {})
    }
    // 键盘可达：聚焦子对话行按 Enter，就在右栏打开对应子对话。
    // 取消删除确认后弹层可能还在收起，先等它关掉再重新打开，别聚焦到正在卸载的节点上
    await closeEnv()
    await openEnv()
    // 子对话栏、运行区里也有同名按钮：限定在独立分支这一行里
    const target = p
      .locator('[data-worktree-row]')
      .filter({ hasText: 'Git+worktree 不再提示文件撞车' })
      .getByRole('button', { name: '在右栏打开子对话「Git+worktree 不再提示文件撞车」' })
    await target.focus()
    await p.keyboard.press('Enter')
    // 子对话在右栏开页签，关闭按钮在右栏页签条上（子对话栏的卡片里也有同名按钮，限定在页签条里）
    const closePane = closeChildTab(p)
    const pane = await closePane.waitFor({ timeout: 5000 }).then(
      () => true,
      () => false,
    )
    if (!pane) errors.push('独立分支：用键盘在行上按 Enter 没有打开子对话')
    else {
      // 面板先出来、子对话内容后加载：等标题真的画出来再判断打开的是哪一个
      // 标题在右栏的子对话页签上（ADR 0047）
      const rightTitle = await p
        .locator('[data-child-tab]')
        .getByText('Git+worktree 不再提示文件撞车')
        .first()
        .waitFor({ timeout: 5000 })
        .then(
          () => true,
          () => false,
        )
      if (!rightTitle) errors.push('独立分支：中间打开的不是对应的子对话')
      await closePane.click()
      await closePane.waitFor({ state: 'detached', timeout: 3000 }).catch(() => {})
    }
    await check(p, '独立分支-打开子对话')
    // 刷新后顺序、计数都不变
    await p.reload()
    await backToTask()
    await openEnv()
    await check(p, '独立分支-刷新后计数', ['3 个没合并'])
    await checkOrder('刷新后')
    await check(p, '独立分支-刷新后顺序')
    await closeEnv()
  }

  // 已归档（用户从菜单里收起 / 删掉）的子对话：任务记录还在、status 还可能写着 running、计划也没做完，
  // 但不能再列进运行区，也不能算进「执行中」（用户报的现象：删掉的任务还挂在运行区，计划 8/10 · 等结果一直不消失）。
  // 用独立页面跑：这条要改 localStorage 造出「已归档」的条目（改完必须整页导航，行上才读得到新数据）。
  // 造的是归档后的落盘状态：这一轮已经停掉（working=false）、计划和 status 还停在原样——正是截图里那行的样子
  {
    const d = await page({ width: 1440, height: 900 })
    await d.goto(base)
    await d.getByText('购物车右上角', { exact: false }).first().click()
    await d.locator('#follow-up').waitFor({ timeout: 10000 })
    const hidden = '内存面板增加 AI 分析'
    /** 运行区里列出来的子对话标题（每行标题按钮的 openTip 里带着名字） */
    const runTitles = () =>
      d.evaluate(() =>
        [...document.querySelectorAll('[aria-label="运行中"]')]
          .flatMap((b) => [...b.children])
          .map((r) => (r.querySelector('button[title*="打开子对话"]')?.innerText || '').trim())
          .filter(Boolean),
      )
    /** 运行区是异步取子对话摘要后才画出来的：等它真的列出子对话行，别在空数组上断言 */
    const waitRunRows = () =>
      d
        .waitForFunction(
          () =>
            [...document.querySelectorAll('[aria-label="运行中"]')].some((box) =>
              [...box.children].some((r) => !!r.querySelector('button[title*="打开子对话"]')),
            ),
          { timeout: 10000 },
        )
        .catch(() => errors.push('已归档：运行区没有列出子对话'))
    await waitRunRows()
    if (!(await runTitles()).includes(hidden)) errors.push(`已归档：运行区一开始没有「${hidden}」，后面的核对没有意义`)
    // 归档它：working 按归档后的样子落成 false，没做完的计划和 status 都留着——
    // 旧实现只看计划没做完，就继续把它画成在跑
    let hit = ''
    await patchData(api.api, (db) => {
      const task = db.tasks.find((x) => x.title === hidden)
      if (!task) return
      task.archived = true
      task.working = false
      hit = task.id
    })
    if (!hit) errors.push(`已归档：演示数据里没有「${hidden}」，造不出这个场景`)
    await d.reload()
    const token = d.locator('[title="Token 用量"], [data-token-usage]').first()
    if (
      !(await token.waitFor({ timeout: 5000 }).then(
        () => true,
        () => false,
      ))
    ) {
      await d.getByText('购物车右上角', { exact: false }).first().click()
      await token.waitFor({ timeout: 10000 }).catch(() => errors.push('已归档：刷新后没回到任务页'))
    }
    await settle(d)
    await waitRunRows()
    const after = await runTitles()
    if (after.includes(hidden)) errors.push(`运行区：已归档的子对话还列在这里（${after.join(' | ')}）`)
    await check(d, '子对话-已收起不再列运行区')
    await d.close()
    // 各块共用一个服务端：归档只给这一块看，后面的块还要用这个子对话
    await patchData(api.api, (db) => {
      const task = db.tasks.find((x) => x.id === hit)
      if (task) task.archived = false
    })
  }

  // 子对话里点运行卡片：在子对话这块面板内换成那次运行的视图，标题栏左边能返回子对话，
  // 右边是 ⋯ 和 ✕（✕ 关掉子对话面板本身，和返回不一样），返回后子对话原样回来
  {
    const key = 'agent-panel-demo-v3'
    const saved = await readData(api.api)
    // 演示数据里没有子对话：照父对话里的工作流任务造一个，并补一条旧的「启动工作流」调用（工具早已停用，旧对话里还有）
    await patchData(api.api, (db) => {
      const parent = db.tasks.find((x) => x.title.includes('购物车右上角'))
      const wf = db.tasks.find(
        (x) => x.mode === 'workflow' && !x.flowRun?.owner && x.runs?.length && x.projectId === parent.projectId,
      )
      if (!wf) return
      db.tasks = db.tasks.filter((x) => x.id !== 'demo-child-run')
      const child = structuredClone(wf)
      Object.assign(child, {
        id: 'demo-child-run',
        parentTaskId: parent.id,
        rootTaskId: parent.id,
        title: '子对话：到货提醒',
        // 照的是工作流运行，造的是自己跑过工作流的旧子对话：是普通对话，没有运行的归属
        mode: parent.mode,
        agentId: parent.agentId,
      })
      delete child.flowRun
      child.messages.splice(1, 0, {
        id: 'demo-child-tool',
        role: 'agent',
        agentId: '',
        step: '',
        text: '',
        at: new Date().toISOString(),
        tools: [
          {
            kind: 'other',
            name: 'MCP__panel__start_plan',
            label: '',
            detail: '',
            input: JSON.stringify({ input: '给商品详情页加「到货提醒」' }),
            output: '工作流跑完了：到货提醒已经加上',
            ms: 1200,
          },
        ],
      })
      db.tasks.push(child)
    })
    const gotoTask = async () => {
      await p.reload()
      await backToTask()
    }
    /** 打开那个子对话：父对话里不再列全部子对话，先写好「这个对话开着哪个子对话」的本地记录（task-child:<父 id>）再加载 */
    const openChild = async () => {
      await p.evaluate((k) => {
        const parent = JSON.parse(localStorage.getItem(k)).tasks.find((x) => x.title.includes('购物车右上角'))
        localStorage.setItem(`task-child:${parent.id}`, 'demo-child-run')
        localStorage.removeItem(`task-run:${parent.id}`)
      }, key)
      await gotoTask()
      // 重新加载后子对话还开在右栏的页签里（右栏页签条上有它，并且在前台）
      await p
        .getByRole('tablist', { name: '文件视图' })
        .getByRole('tab', { name: /到货提醒/ })
        .waitFor({ timeout: 10000 })
        .catch(() => errors.push('子对话：重新加载后右栏页签条上没有「到货提醒」页签'))
      await p
        .locator('[data-child-view]')
        .getByRole('button', { name: /第 1 次运行/ })
        .waitFor({ timeout: 5000 })
        .catch(() => {})
    }
    // 右栏文件面板（项目文件 / 本对话改动）默认开着：清掉本地记录、直接重新加载，验的才是真默认状态；
    // 收起后按钮标成未展开，再点回来
    {
      await p.evaluate(() => {
        for (const k of Object.keys(localStorage)) if (k.startsWith('task-files:')) localStorage.removeItem(k)
        // 只验文件栏：会话栏关着，1440 宽才放得下文件栏（两个都开时后打开的留着，见 02-task）
        localStorage.setItem('task-session-bar', 'closed')
      })
      await p.reload()
      const token = p.locator('[title="Token 用量"], [data-token-usage]').first()
      if (
        !(await token.waitFor({ timeout: 5000 }).then(
          () => true,
          () => false,
        ))
      )
        await p.getByText('购物车右上角', { exact: false }).first().click()
      await token.waitFor({ timeout: 5000 }).catch(() => {})
      await settle(p)
      // 会话栏收起时，它的上下文细分挪到输入框下面那一排：小块在，点开是同一份细分
      {
        const chip = p.locator('[data-context-chip]')
        if (!(await chip.isVisible().catch(() => false))) errors.push('会话栏收起：输入框下面没有上下文小块')
        else {
          await chip.click()
          await settle(p)
          await check(p, '上下文小块-会话栏收起', ['已使用', '空闲空间', '距自动压缩还剩'])
          await p.keyboard.press('Escape')
          await settle(p)
        }
      }
      // 弹出提问（子对话请用户决定）时输入框让位给选择弹窗：上下文圆环不能回落到这一排、和小块并排成两个
      {
        const key = 'agent-panel-demo-v3'
        const saved = await p.evaluate((k) => localStorage.getItem(k), key)
        await p.evaluate((k) => {
          const db = JSON.parse(localStorage.getItem(k))
          const task = db.tasks.find((x) => x.title.includes('购物车右上角'))
          task.child = {
            ...task.child,
            parentAsks: [{ id: 'demo-ask', question: '角标用红色还是主题色？', options: ['红色', '主题色'] }],
          }
          localStorage.setItem(k, JSON.stringify(db))
        }, key)
        await p.reload()
        const chip = p.locator('[data-context-chip]')
        if (
          !(await chip.waitFor({ timeout: 10000 }).then(
            () => true,
            () => false,
          ))
        )
          await p.getByText('购物车右上角', { exact: false }).first().click()
        await chip.waitFor({ timeout: 5000 }).catch(() => {})
        await settle(p)
        const rings = await p.locator('[title="上下文占用"]:visible').count()
        if (rings !== 1) errors.push(`弹出提问时：上下文圆环应只有 1 个，实际 ${rings} 个`)
        await check(p, '上下文小块-弹出提问')
        await p.evaluate(([k, v]) => localStorage.setItem(k, v), [key, saved])
        await p.reload()
        await p
          .getByText('购物车右上角', { exact: false })
          .first()
          .click()
          .catch(() => {})
        await settle(p)
      }
      const aside = p.locator('[data-task-panel]')
      const open = p.getByRole('button', { name: '显示文件', exact: true })
      const fold = p.getByRole('button', { name: '收起文件面板', exact: true })
      // 等对话加载完再看右栏：非开发者模式下加载时只有一个转圈（无限动画），settle 不会替我们等到加载结束
      // （以前分步加载日志的淡入淡出是有限动画，碰巧把这段时间等过去了）
      const asideShown = await aside.waitFor({ timeout: 10000 }).then(
        () => true,
        () => false,
      )
      if (!asideShown) errors.push('文件面板：默认没有展开')
      else if (!(await fold.count())) errors.push('文件面板：展开时没有「收起文件面板」')
      else {
        await check(p, '文件面板-默认展开', ['src'])
        await fold.click()
        await settle(p)
        if (await aside.isVisible().catch(() => false)) errors.push('文件面板：点收起后右栏还占着位置')
        if ((await open.getAttribute('aria-expanded')) !== 'false') errors.push('文件面板：收起后按钮没标成未展开')
        await open.click()
        await settle(p)
        if (!(await aside.isVisible().catch(() => false))) errors.push('文件面板：再点一次文件面板没回来')
      }
    }
    await openChild()
    await check(p, '子对话-面板', ['子对话：到货提醒'])
    // 子对话在右栏开页签（和项目文件、本对话改动并排），中间还是父对话；
    // 切到项目文件页签时子对话藏起来但页签留着，再点子对话页签回来
    {
      const aside = p.locator('[data-task-panel]')
      if (!(await aside.isVisible().catch(() => false))) errors.push('子对话页签：打开子对话后右栏没有显示')
      const tabs = p.getByRole('tablist', { name: '文件视图' })
      const childTab = tabs.getByRole('tab', { name: /到货提醒/ })
      if (
        !(await aside
          .locator('[data-child-view]')
          .isVisible()
          .catch(() => false))
      )
        errors.push('子对话页签：子对话没有在右栏显示')
      if (!(await childTab.count())) errors.push('子对话页签：右栏页签条上没有子对话的页签')
      else {
        // 页签条右端的工具区跟着页签换（ADR 0047）：子对话页只有子对话的按钮，文件页只有文件页的按钮
        const tools = (name) => p.getByRole('toolbar', { name })
        const has = (name, btn) =>
          tools(name).getByRole('button', { name: btn, exact: true }).filter({ visible: true }).count()
        if (!(await has('子对话操作', '更多操作'))) errors.push('工具区：子对话页签上没有子对话的「更多操作」')
        if (await has('子对话操作', '查找文件')) errors.push('工具区：子对话页签上出现了文件页的「查找文件」')
        if (await aside.locator('[data-child-view] header[class*="group/hdr"]').count())
          errors.push('子对话页签：子对话面板里还画着自己的标题栏')
        await tabs.getByRole('tab').first().click()
        await settle(p)
        if (await childView(p).count()) errors.push('子对话页签：点项目文件页签后还显示子对话')
        if (!(await childTab.count())) errors.push('子对话页签：切到项目文件后子对话页签被关掉了')
        if (!(await has('文件操作', '查找文件'))) errors.push('工具区：项目文件页签上没有「查找文件」')
        if (await has('文件操作', '更多操作')) errors.push('工具区：项目文件页签上还显示子对话的「更多操作」')
        await childTab.click()
        await settle(p)
        if (!(await childView(p).count())) errors.push('子对话页签：点子对话页签没切回子对话')
        // 双击子对话页签就地改名，Esc 取消
        await childTab.dblclick()
        const box = p.getByRole('textbox', { name: '子对话标题' })
        if (
          !(await box.waitFor({ timeout: 3000 }).then(
            () => true,
            () => false,
          ))
        )
          errors.push('子对话页签：双击页签没有出现改名输入框')
        else {
          await p.keyboard.press('Escape')
          if (
            !(await box.waitFor({ state: 'detached', timeout: 3000 }).then(
              () => true,
              () => false,
            ))
          )
            errors.push('子对话页签：改名时按 Esc 没有取消')
        }
      }
      await check(p, '子对话-页签')
    }
    // 子对话的进程面板只算它自己：父对话和兄弟的进程都不能出现
    {
      await pinHeader('对话进程')
      const btn = p.getByRole('button', { name: '对话进程' }).last()
      await btn.click()
      const panel = p.locator('[data-radix-popper-content-wrapper]').filter({ hasText: '内存合计' }).last()
      await panel
        .getByText('这个对话现在没有在跑的进程')
        .waitFor({ timeout: 10000 })
        .catch(() => errors.push('对话进程-子对话：没有进程在跑时没有照实说明'))
      const text = (await panel.textContent().catch(() => '')) ?? ''
      // 预置的子对话没有进程在跑：这里看的是面板只算它自己，父对话和兄弟的不出现（有进程时的分组在 02c 的活对话里看）
      if (text.includes('购物车右上角的数量角标')) errors.push('对话进程-子对话：显示了父对话的进程')
      if (text.includes('内存面板增加 AI 分析')) errors.push('对话进程-子对话：显示了兄弟子对话的进程')
      await check(p, '子对话-对话进程-子树')
      await p.keyboard.press('Escape')
    }
    const runCard = p.locator('[data-child-view]').getByRole('button', { name: /第 1 次运行/ })
    // 旧的「启动工作流」那一行是普通工具行：点标题打开看要求和输出的窗口，不再打开运行
    {
      const row = p.locator('[data-child-view]').getByRole('button', { name: '给商品详情页加「到货提醒」' }).first()
      await row.click({ timeout: 5000 }).catch(() => errors.push('旧的启动工作流：子对话里没有这一行'))
      const win = p.getByRole('dialog').filter({ hasText: '工作流跑完了：到货提醒已经加上' })
      await win.waitFor({ timeout: 5000 }).catch(() => errors.push('旧的启动工作流：点开没有显示这次的输出'))
      if (await p.getByRole('button', { name: '返回子对话' }).count())
        errors.push('旧的启动工作流：不该再把子对话换成运行视图')
      await check(p, '子对话-旧的启动工作流')
      await p.keyboard.press('Escape')
      await win.waitFor({ state: 'detached', timeout: 3000 }).catch(() => errors.push('旧的启动工作流：窗口关不掉'))
    }
    if (!(await runCard.count())) errors.push('子对话：没有这次运行的卡片')
    // 点运行卡片：面板内换成这次运行的视图，不是把内容铺在子对话里
    await runCard.click()
    await check(p, '子对话-运行视图', ['子对话：到货提醒', '第 1 次运行'])
    // 运行页能切到流程图（ADR 0044）：标题栏的「输出 / 流程图」切换，流程图页画这次运行的节点，再切回输出
    {
      const tabs = p.getByRole('radiogroup', { name: '运行的视图' })
      if (!(await tabs.count())) errors.push('子对话运行视图：标题栏没有「输出 / 流程图」切换')
      else {
        await tabs.getByRole('radio', { name: '流程图' }).click()
        await p
          .locator('.react-flow')
          .first()
          .waitFor({ timeout: 10000 })
          .catch(() => errors.push('子对话运行视图：切到流程图后没有画出流程图'))
        await settle(p)
        await check(p, '子对话-运行视图-流程图')
        await tabs.getByRole('radio', { name: '输出' }).click()
        await settle(p)
        if (await p.locator('.react-flow').count()) errors.push('子对话运行视图：切回输出后流程图还在')
      }
    }
    if (!(await p.getByRole('button', { name: '返回子对话' }).count()))
      errors.push('子对话运行视图：标题栏左边没有返回子对话的按钮')
    if (!(await p.getByRole('button', { name: '关闭子对话面板' }).count()))
      errors.push('子对话运行视图：标题栏右边没有关闭子对话面板的按钮')
    // 子对话启动的工作流也能补充要求：输入框跟着放进运行视图底下，盖住的子对话里不再留一个
    {
      const box = await p.evaluate(() => {
        const view = document.querySelector('button[aria-label="返回子对话"]')?.closest('.absolute')
        return {
          inView: view?.querySelectorAll('#follow-up').length ?? 0,
          under: view?.parentElement ? [...view.parentElement.querySelectorAll('#follow-up')].length : 0,
        }
      })
      if (box.inView !== 1) errors.push(`子对话运行视图：底下应该有一个输入框（现在 ${box.inView} 个）`)
      else if (box.under !== 1) errors.push(`子对话运行视图：被盖住的子对话里还留着输入框（共 ${box.under} 个）`)
    }
    // 窄窗口：标题截断，但返回和 ✕ 不能被挤掉（手机上子对话面板占满整个宽度）
    {
      await p.setViewportSize({ width: 420, height: 860 })
      await settle(p)
      const back = await p.getByRole('button', { name: '返回子对话' }).boundingBox()
      const close = await p.getByRole('button', { name: '关闭子对话面板' }).boundingBox()
      if (!back || !close) errors.push('子对话运行视图（窄窗口）：返回或关闭按钮不见了')
      else if (back.x < 0 || close.x + close.width > 420)
        errors.push(`子对话运行视图（窄窗口）：标题把按钮挤出视口（返回 ${back.x}，关闭 ${close.x + close.width}）`)
      await check(p, '子对话-运行视图-窄窗口')
      await p.setViewportSize({ width: 1440, height: 900 })
      await settle(p)
    }
    // 返回：回到子对话，不是关掉面板
    await p.getByRole('button', { name: '返回子对话' }).click()
    await p
      .getByRole('button', { name: '返回子对话' })
      .waitFor({ state: 'detached', timeout: 3000 })
      .catch(() => {})
    await check(p, '子对话-返回', ['子对话：到货提醒'])
    if (await p.getByRole('button', { name: '返回子对话' }).count())
      errors.push('子对话运行视图：点了返回，运行的视图还在')
    // 返回后还能再打开
    await runCard.click()
    await check(p, '子对话-运行视图-再打开', ['第 1 次运行'])
    // ✕：关掉子对话面板本身，回到父对话的文件面板
    await p.getByRole('button', { name: '关闭子对话面板' }).click()
    await p
      .getByText('子对话：到货提醒')
      .first()
      .waitFor({ state: 'detached', timeout: 3000 })
      .catch(() => {})
    await check(p, '子对话-关闭面板', ['购物车右上角'])
    if (await p.getByText('子对话：到货提醒').count()) errors.push('子对话运行视图：点 ✕ 后子对话面板还在')
    await writeData(api.api, saved)
    await gotoTask()
  }

  // 用户点「解决」时计划一并收口（见 server/tasks/index.ts 的 settleChildForUser）：
  // 造一条「计划 2/6 没做完、这一轮没在跑、没有独立分支要合回」的子对话，点解决后折叠头要说全部完成、
  // 「n 步没做完」的提示消失、标题栏换成「已解决」。真机上分支没合回会先被拦住，这里验的是计划收口这件事
  {
    const KEY = 'agent-panel-demo-v3'
    const TITLE = '修侧栏时间显示'
    const done = 2
    const patched = await p.evaluate(
      ([k, title, doneCount]) => {
        const db = JSON.parse(localStorage.getItem(k) ?? '{}')
        const child = (db.tasks ?? []).find((x) => x.title === title)
        if (!child) return false
        // 演示里这条是已解决的：改回未解决才有「解决」按钮可点；独立分支也去掉，
        // 只留「计划没做完」这一条原因，否则验的不是计划收口
        child.resolved = false
        child.worktree = undefined
        // CLI 停在等下一句上（进程还活着）：计划没做完、进程已回收的不再列进运行区（见 shared/task.ts 的 childIcon），
        // 这里要的是「还在进行、能点解决」的那一行
        child.awaitingUser = true
        const at = new Date(Date.now() - 30 * 60_000).toISOString()
        child.plans = [
          {
            id: `${child.id}-plan`,
            title: '收口计划',
            createdAt: at,
            doneAt: '',
            summary: '',
            autoSummary: false,
            steps: Array.from({ length: 6 }, (_, i) => ({
              id: String(i + 1),
              title: `第 ${i + 1} 步`,
              status: i < doneCount ? 'done' : 'pending',
              note: '',
              waits: [],
              startedAt: at,
              endedAt: i < doneCount ? at : '',
              children: [],
            })),
          },
        ]
        localStorage.setItem(k, JSON.stringify(db))
        return true
      },
      [KEY, TITLE, done],
    )
    if (!patched) errors.push('点解决收口计划：演示数据里没有可用的子对话，用例前提不成立')
    else {
      // 预置的子对话没有活着的 CLI，运行区不列它（进程回收了就不算还在进行）：直接按「右栏开着哪个子对话」的本地记录打开
      await p.evaluate(
        ([k, title]) => {
          const db = JSON.parse(localStorage.getItem(k))
          const parent = db.tasks.find((x) => x.title.includes('购物车右上角'))
          const child = db.tasks.find((x) => x.title === title)
          localStorage.setItem(`task-child:${parent.id}`, child.id)
          localStorage.removeItem(`task-run:${parent.id}`)
        },
        [KEY, TITLE],
      )
      await p.reload()
      await backToTask()
      {
        const pane = '[data-child-view]'
        // 子对话的按钮在右栏页签条右端的工具区（ADR 0047），不在子对话面板里
        const tools = '[role="toolbar"][aria-label="子对话操作"]'
        const solve = p.locator(`${tools} button[aria-label="解决"]`).first()
        const opened = await solve.waitFor({ timeout: 10000 }).then(
          () => true,
          () => false,
        )
        if (!opened) errors.push('点解决收口计划：右栏子对话里没有「解决」按钮，用例前提不成立')
        else {
          /** 右栏子对话的计划折叠头：说了什么、还挂着几步没做完、标题栏是不是已解决 */
          const head = () =>
            p.evaluate(
              ([sel, bar]) => {
                const box = document.querySelector(`${sel} [data-status-row="plan"]`)
                const btn = box?.querySelector('button[aria-label="执行计划"]')
                return {
                  text: (btn?.textContent || '').replace(/\s+/g, ' ').trim(),
                  left: !!box?.querySelector('[data-plan-left]'),
                  solved: !!document.querySelector(`${bar} [title="已解决"]`),
                  resolveBtn: !!document.querySelector(`${bar} button[aria-label="解决"]`),
                }
              },
              [pane, tools],
            )
          const before = await head()
          if (!before.text.includes(`计划 ${done}/6`))
            errors.push(`点解决收口计划：前提不成立，折叠头是「${before.text}」，不是「计划 ${done}/6」`)
          await solve.click()
          const finished = await p
            .waitForFunction(
              (sel) => {
                const box = document.querySelector(`${sel} [data-status-row="plan"]`)
                const btn = box?.querySelector('button[aria-label="执行计划"]')
                return !!btn && (btn.textContent || '').includes('计划已完成')
              },
              pane,
              { timeout: 10000 },
            )
            .then(
              () => true,
              () => false,
            )
          const after = await head()
          if (!finished) errors.push(`点解决收口计划：点完「解决」折叠头还是「${after.text}」，没有变成计划已完成`)
          if (after.left) errors.push('点解决收口计划：还挂着「n 步没做完（已保留）」的提示')
          if (!after.solved) errors.push('点解决收口计划：点完没有换成「已解决」')
          if (after.resolveBtn) errors.push('点解决收口计划：已解决后还留着「解决」按钮')
          if (finished) await check(p, '子对话-点解决后计划全部完成', ['计划已完成', '已解决'])
        }
      }
    }
  }

  // 父对话自己在跑时运行区仍然列出子对话（从 02-task 挪过来：主题属于子对话这一片）：
  // 以前运行区绑在「最后一段」上（last 含 !working），父对话一跑整段就不渲染，子对话一条也列不出来
  {
    const key = 'agent-panel-demo-v3'
    const saved = await p.evaluate((k) => localStorage.getItem(k), key)
    await p.evaluate((k) => {
      const db = JSON.parse(localStorage.getItem(k))
      const task = db.tasks.find((x) => x.title.includes('购物车右上角'))
      task.status = 'running'
      task.working = true
      localStorage.setItem(k, JSON.stringify(db))
    }, key)
    await p.reload()
    await backToTask()
    // 子对话列表 4 秒一轮，先等运行区里真的出现子对话行再数
    const seenKids = await p
      .waitForFunction(
        () =>
          [...document.querySelectorAll('[aria-label="运行中"]')].some((box) =>
            [...box.children].some((r) => (r.innerText || '').trim().startsWith('子对话')),
          ),
        { timeout: 10000 },
      )
      .then(
        () => true,
        () => false,
      )
    if (!seenKids) errors.push('父对话在跑时运行区没有列出子对话')
    else {
      // 运行区列出的子对话标题（按显示顺序）：取行上的读屏名「在右栏打开子对话「标题」」
      const runTitles = await p.evaluate(() =>
        [...document.querySelectorAll('[aria-label="运行中"]')].flatMap((box) =>
          [...box.children]
            .filter((r) => (r.innerText || '').trim().startsWith('子对话'))
            .map((r) => {
              const sel = '[aria-label^="在右栏打开子对话「"]'
              const el = r.matches(sel) ? r : r.querySelector(sel)
              return (el?.getAttribute('aria-label') || '').replace(/^在右栏打开子对话「/, '').replace(/」$/, '')
            }),
        ),
      )
      // 对照口径：子对话弹层「全部」里按状态分组的「执行中 · N」那一组。分组走 childStage，
      // 运行区走 visibleChildren，不是同一个函数，所以逐项对上才算数。以前写死「正好 5 个」，
      // 演示数据一改就误报；和弹层「运行中」页签比条数又是同一份数据自己比自己，测不出东西
      await p.locator('[data-status-row="children"] button[aria-expanded]').first().click()
      const popped = await p
        .locator('[data-child-summary]')
        .first()
        .waitFor({ timeout: 3000 })
        .then(
          () => true,
          () => false,
        )
      if (!popped) errors.push('父对话在跑时：点「子对话」没有打开子对话弹层，没法对照运行区')
      else {
        await p.getByRole('button', { name: '全部', exact: true }).first().click()
        /** 弹层里的分组：标题「执行中 · N」写的个数和组里实际列出的标题 */
        const groups = await p.evaluate(() => {
          const list = document.querySelector('[data-child-item]')?.parentElement?.parentElement
          const out = []
          for (const el of list?.children ?? []) {
            const head = el.tagName === 'P' ? /^(.+?) · (\d+)$/.exec((el.textContent || '').trim()) : null
            if (head) out.push({ label: head[1], count: Number(head[2]), titles: [] })
            const item = el.querySelector('[data-child-item]')
            if (item && out.length)
              out[out.length - 1].titles.push((item.querySelector('span.text-body')?.textContent || '').trim())
          }
          return out
        })
        const running = groups.find((g) => g.label === '执行中')
        if (!running) errors.push(`父对话在跑时：子对话弹层「全部」里没有「执行中」分组（${JSON.stringify(groups)}）`)
        else {
          if (running.titles.length !== running.count)
            errors.push(`子对话弹层：「执行中 · ${running.count}」下面实际列了 ${running.titles.length} 个`)
          // 前提：至少两个在跑，才测得出「运行区把在跑的全列出来，不只第一个」
          if (running.count < 2)
            errors.push(`父对话在跑时：演示数据只有 ${running.count} 个执行中的子对话，用例前提不成立`)
          // 运行区还列在等你处理的（提问、等你操作，见 child-line.ts 的 childNeedsYou）：对照「需要你处理」+「执行中」两组
          const needs = groups.find((g) => g.label === '需要你处理')?.titles ?? []
          const expect = [...needs, ...running.titles]
          if (runTitles.join('\n') !== expect.join('\n'))
            errors.push(
              `父对话在跑时运行区列的子对话（${runTitles.length} 个：${runTitles.join('、')}）和弹层「需要你处理」+「执行中 · ${running.count}」（${expect.join('、')}）对不上`,
            )
        }
      }
      await p.keyboard.press('Escape')
    }
    await check(p, '子对话-父对话在跑时仍列出')
    await p.evaluate(([k, raw]) => (raw ? localStorage.setItem(k, raw) : localStorage.removeItem(k)), [key, saved])
    await p.reload()
    await backToTask()
  }

  // Bug 诊断报告（ADR 0045）：等确认期间子对话算执行中（父对话页不单独放按钮），
  // 「查看报告」只在子对话里交报告的那一行工具调用上；点开审阅弹窗：多版切换、标注能选「疑问 / 改方案 / 补充信息」
  {
    const key = 'agent-panel-demo-v3'
    const saved = await p.evaluate((k) => localStorage.getItem(k), key)
    // 用 patchDemoOnce 在重新加载、页面脚本还没跑起来之前改：在当前页 evaluate 里改 localStorage 再 reload，
    // 当前页还在跑的请求可能在 reload 之前把旧数据写回去，改动被盖掉
    // （子对话还是「已收起」、没有诊断报告，这一段七条断言一起失败，见 docs/lessons/ui-check-demo-data.md）
    await patchDemoOnce(p, 'diagnosis-report', (db) => {
      const parent = db.tasks.find((x) => x.title.includes('购物车右上角'))
      // 用一个已经停下的子对话（演示里在跑的子对话会被模拟执行改写消息）：解决标记去掉，等确认期间算执行中
      const kid = db.tasks.find((x) => x.parentTaskId === parent.id && x.title.includes('修侧栏时间显示'))
      Object.assign(kid, { resolved: false, status: 'done', working: false })
      const at = new Date().toISOString()
      const base = {
        at,
        symptom: '购物车角标在删除最后一件商品后仍显示 1',
        repro: '加入一件商品后删除，角标停在 1',
        location: 'web/src/cart/badge.ts:21 count() → store.ts:48 items',
        evidence: '日志「[cart] remove id=3 left=0」← store.ts:52 删除后没有派发 change 事件',
        rootCause: 'store.ts 删除最后一件时提前 return，没有通知订阅者',
        confirmed: true,
        excluded: '接口返回：删除接口返回的列表已经是空的',
        fix: 'store.ts:52 去掉提前 return，统一在末尾派发 change',
        files: ['web/src/cart/store.ts'],
        risk: '只影响购物车的删除',
        verify: 'store.test.ts 新增「删除最后一件后角标归零」，改前失败、改后通过',
        answers: [],
        overall: '',
        before: [],
        // ADR 0046 的档案字段：调用栈、时间线、引入点、影响面、候选方案
        level: 'standard',
        // 调用栈树（设计稿 2026-11-13）：入口 → 出错点 → 没走到的派发 → 事件边界 → 现象，旁支收起
        stack: [
          {
            id: 'S1',
            role: 'entry',
            file: 'web/src/cart/CartPage.tsx',
            line: 88,
            fn: 'CartPage.onDelete',
            note: '点删除按钮',
          },
          {
            id: 'S2',
            parent: 'S1',
            file: 'web/src/cart/store.ts',
            line: 48,
            fn: 'remove(id)',
            note: '删掉这一件，算剩几件',
            values: [{ name: 'left', actual: '0' }],
          },
          {
            id: 'S3',
            parent: 'S2',
            role: 'fault',
            file: 'web/src/cart/store.ts',
            line: 52,
            fn: 'if (left === 0) return',
            note: '剩 0 件时直接返回，派发在它后面',
            cond: { text: 'left === 0', took: '真' },
            values: [{ name: 'left', actual: '0', expected: '继续派发 count=0' }],
            check: {
              ok: true,
              why: '',
              start: 51,
              code: "  const left = items.size\n  if (left === 0) return\n  emit('cart:change', { count: left })",
            },
          },
          {
            id: 'S4',
            parent: 'S2',
            role: 'missed',
            file: 'web/src/cart/store.ts',
            line: 53,
            fn: "emit('cart:change', { count })",
            note: '该派发却没派发',
          },
          {
            id: 'S5',
            parent: 'S4',
            role: 'missed',
            edge: 'event',
            edgeNote: '事件 cart:change',
            file: 'web/src/cart/badge.ts',
            line: 12,
            fn: 'Badge.onCartChange',
            note: '收到事件才改角标',
          },
          {
            id: 'S6',
            parent: 'S5',
            role: 'symptom',
            file: 'web/src/cart/badge.ts',
            line: 21,
            fn: '现象：角标停在 1',
            note: '刷新后从存储重读才归零',
          },
          { id: 'S7', parent: 'S2', role: 'side', file: 'web/src/cart/store.ts', line: 60, fn: 'persist()' },
          { id: 'S8', parent: 'S2', role: 'side', file: 'web/src/cart/store.ts', line: 61, fn: "track('remove')" },
        ],
        timeline: [
          { at: '2026-10-27', source: 'c0ffee1', kind: 'change', text: '购物车删除重构：派发挪进循环', abnormal: true },
          { at: '10:02:01', source: 'store.ts:52', kind: 'event', text: '[cart] remove id=3 left=0' },
        ],
        attribution: {
          category: 'recent',
          change: 'c0ffee1',
          author: '李四',
          date: '2026-10-27',
          title: '购物车删除重构',
          how: 'blame',
          confidence: 'high',
          note: 'blame 指到这次提交，前一版跑复现用例通过',
        },
        rating: { tier: 'mid', percent: 92, why: '重构时没想到 left=0 这个边界；证据链三环都有原文' },
        consistency: [{ observation: '只在删最后一件时出现', explanation: '只有 left=0 时提前 return' }],
        impact: [{ area: '购物车角标', effect: '删除后刷新', verify: 'store.test.ts' }],
        options: [
          {
            id: 'A',
            title: '去掉提前 return',
            change: 'store.ts:52',
            files: ['web/src/cart/store.ts'],
            covers: '角标',
          },
          {
            id: 'B',
            title: '角标自己轮询数量',
            change: 'badge.ts 定时读',
            files: ['web/src/cart/badge.ts'],
            covers: '角标',
            misses: '别的订阅者',
          },
        ],
        chosen: { id: 'A', why: '修在源头', whyNotOthers: 'B 只是绕过，别的订阅者照样收不到' },
        // 2026-11-07 的报告字段：证据链三环、具体改动（一个文件一行）；方案比较带判定
        chain: [
          { step: 'trigger', text: '删除购物车最后一件商品', proof: '复现步骤第 2 步，必现' },
          {
            step: 'fault',
            text: 'remove 在 left=0 时提前 return',
            proof: '日志 [cart] remove id=3 left=0 之后没有 change',
          },
          { step: 'symptom', text: '角标停在 1', proof: '刷新后才归零' },
        ],
        changes: [
          { file: 'web/src/cart/store.ts', what: 'remove 去掉 left === 0 时的提前 return，总是派发 change' },
          { file: 'web/src/cart/store.test.ts', what: '删最后一件后断言角标归零', isNew: true },
        ],
      }
      kid.bug = { kind: 'report' }
      kid.bug.diagnoses = [
        // 第 1 版你提了问题和补充（intent: ask），它按此重出第 1.1 版（用户 2026-11-13 定的小版本）：结论没变，证据补了一句
        {
          ...base,
          version: 1,
          rev: 1,
          status: 'superseded',
          intent: 'ask',
          notes: [
            { id: 1, quote: '提前 return', kind: 'question', comment: '为什么以前没出现？' },
            { id: 2, quote: '', kind: 'info', comment: '上周合过购物车删除的重构' },
          ],
        },
        {
          ...base,
          version: 2,
          rev: 1,
          status: 'pending',
          notes: [],
          risk: `${base.risk}；结算页的角标走同一个订阅，一起验证`,
          whatChanged: '按你补充的重构，影响和风险里加上结算页的角标',
          answers: [
            { id: 1, answer: '上周的重构把派发挪进了循环里' },
            { id: 2, answer: '对上了引入点 a1b2c3，根因不变', stance: 'used' },
          ],
        },
      ]
      kid.requests = []
      kid.messages.push({
        id: 'demo-diag-tool',
        role: 'agent',
        agentId: '',
        step: '',
        text: '',
        at,
        tools: [
          {
            kind: 'other',
            name: 'MCP__panel__submit_diagnosis',
            label: '',
            detail: '',
            input: JSON.stringify({ rootCause: 'store.ts 删除最后一件时提前 return', fix: '去掉提前 return' }),
            output: '已交诊断报告第 2 版，等用户确认。现在结束这一轮回复，确认之前不要改任何文件。',
            ms: 800,
          },
        ],
      })
      localStorage.setItem(`task-child:${parent.id}`, kid.id)
      localStorage.removeItem(`task-run:${parent.id}`)
    })
    await p.reload()
    await backToTask()
    // 父对话不为它单独放一行：等报告期间它照常是在跑的子对话，那一行的说明写在等什么
    if (await p.locator('[data-child-request]').count())
      errors.push('诊断报告：父对话页不该为等确认的诊断报告单独放一行')
    await p
      .getByText('等你查看诊断报告第 1.1 版', { exact: false })
      .first()
      .waitFor({ timeout: 10000 })
      .catch(() => errors.push('诊断报告：父对话里在跑的子对话那一行没有写「等你查看诊断报告第 1.1 版」'))
    if (!(await p.getByText('报告待确认', { exact: true }).count()))
      errors.push('诊断报告：父对话里那一行没有用「报告待确认」和别的执行中区分开')
    // 报告交上来时自动弹一次审阅弹窗（每一版只弹一次，关掉后不再弹）
    await p
      .getByRole('dialog')
      .getByRole('button', { name: '确认方案，开始修' })
      .waitFor({ timeout: 10000 })
      .catch(() => errors.push('诊断报告：交上来时没有自动弹出审阅弹窗'))
    await p.keyboard.press('Escape')
    await settle(p)
    if (await p.getByRole('dialog').getByRole('button', { name: '确认方案，开始修' }).count())
      errors.push('诊断报告：自动弹出的审阅弹窗关掉后又弹了一次')
    // 子对话页：等确认的报告像子任务一样放在最下面的运行区，不跟着交报告那一行收进工具的折叠里
    if (!(await childView(p).locator('.proc-list').getByText('诊断报告', { exact: true }).count()))
      errors.push('诊断报告：子对话最下面的运行区没有等确认的报告那一行')
    // 父对话页上也有入口：不用先进子对话找交报告那一行
    if (!(await p.locator('.proc-list').getByRole('button', { name: '查看报告' }).count()))
      errors.push('诊断报告：父对话页「正在运行」里那个子对话的行上没有「查看报告」')
    // Bug 子对话那一行直接画五步进度（分析稿 U8）：论证 / 根因 / 修复方案 / 修复 / 验证，走过的打勾、正在的实心点
    {
      const dots = p.locator('.proc-list [data-bug-steps]').first()
      const label = (await dots.getAttribute('aria-label', { timeout: 5000 }).catch(() => null)) ?? ''
      if (!/论证 ✓.*根因.*修复方案.*修复.*验证 ○/.test(label))
        errors.push(`诊断报告：父对话里 Bug 那一行没有画五步进度（${label || '没有'}）`)
    }
    // 「查看报告」只在运行区的报告卡片上（用户 2026-11-07 定），交报告那一行工具调用不再放
    const open = childView(p).locator('.proc-list').getByRole('button', { name: '查看报告' })
    await open
      .first()
      .waitFor({ timeout: 10000 })
      .catch(() => errors.push('诊断报告：子对话运行区的报告卡片上没有「查看报告」'))
    await check(p, '诊断报告-子对话里的工具行')
    // 交报告是收尾动作（回复折叠重设计 §3.1）：总结之后只剩收尾调用时不出协调小行，等你看的入口只在运行区的报告卡片上
    if (await open.count()) {
      // 卡片旧的在上、新的在下：点最下面那张，看的是在等确认的最新一份
      await open.last().click()
      const dlg = p.getByRole('dialog')
      await dlg
        .getByRole('button', { name: '确认方案，开始修' })
        .waitFor({ timeout: 10000 })
        .catch(() => errors.push('诊断报告：弹窗里没有「确认方案，开始修」'))
      // 决策卡在最上面（用户 2026-11-07 确认的设计稿）：一句话结论、要你做的；背景收在「依据和背景」里
      if (!(await dlg.locator('[data-diagnosis-card]').getByText('选方案 A：去掉提前 return').count()))
        errors.push('诊断报告：最上面没有决策卡的一句话结论')
      // 根因等级、把握百分比、提交人在决策卡上醒目显示（用户 2026-11-10）
      const strip = dlg.locator('[data-cause-strip]')
      for (const want of ['中级', '92', '李四', 'c0ffee1'])
        if (!(await strip.getByText(want, { exact: false }).count()))
          errors.push(`诊断报告：决策卡上没有显示「${want}」（根因等级 / 把握 / 提交人）`)
      if (!(await dlg.getByRole('button', { name: /依据和背景/ }).count()))
        errors.push('诊断报告：没有收起的「依据和背景」')
      if (!(await dlg.getByText('具体改动').count())) errors.push('诊断报告：方案页没有「具体改动」')
      // 候选方案表撑满、选定那一列整列上色（分析稿 U7）；标注栏默认展开（用户 2026-11-13），能手动收成一条
      const chosenHead = dlg.locator('table[data-chosen-table] th[data-chosen]')
      if (
        !/方案 A/.test(
          (await chosenHead
            .first()
            .textContent()
            .catch(() => '')) ?? '',
        )
      )
        errors.push('诊断报告：候选方案表没有标出选定的那一列')
      else {
        const [table, doc] = await Promise.all([
          dlg.locator('table[data-chosen-table]').first().boundingBox(),
          dlg.locator('[data-review-doc]').first().boundingBox(),
        ])
        if (!table || !doc || table.width < doc.width - 2) errors.push('诊断报告：候选方案表没有撑满正文宽度')
      }
      if (await dlg.locator('[data-notes-folded]').count()) errors.push('诊断报告：标注栏应默认展开，不该收成一条')
      await check(p, '诊断报告-决策卡')
      // 停靠到右栏（分析稿 U7）：报告挪进右栏的页签，对话还能看、能点；转回弹窗也行
      await dlg.getByRole('button', { name: '停靠到右栏', exact: true }).click()
      const docked = p.locator('[data-task-panel] [data-review-docked]')
      await docked
        .getByRole('button', { name: '确认方案，开始修' })
        .waitFor({ timeout: 5000 })
        .catch(() => errors.push('诊断报告：点「停靠到右栏」后右栏里没有报告'))
      if (await p.getByRole('dialog').count()) errors.push('诊断报告：停靠到右栏后弹窗还盖着页面')
      await check(p, '诊断报告-停靠到右栏')
      await docked.getByRole('button', { name: '转成弹窗', exact: true }).click()
      await dlg
        .getByRole('button', { name: '确认方案，开始修' })
        .waitFor({ timeout: 5000 })
        .catch(() => errors.push('诊断报告：从右栏「转成弹窗」后没有回到弹窗'))
      if (await docked.count()) errors.push('诊断报告：转成弹窗后右栏里还留着报告')
      // 版本在标题栏的下拉里选（用户 2026-11-05：不要把所有版本排在正文上面）
      const verPick = dlg.getByRole('combobox', { name: '版本' })
      if (!(await verPick.count())) errors.push('诊断报告：有两版却没有版本下拉')
      if (await dlg.getByRole('radiogroup', { name: '版本' }).count()) errors.push('诊断报告：版本还排在正文上面')
      if (!(await dlg.getByText('上周的重构把派发挪进了循环里').count()))
        errors.push('诊断报告：第 1.1 版没有显示对上一版意见的回答')
      // 按你的提问重出（用户 2026-11-13 定）：报告上方写结论变没变，能切到「对比上一份」看改了哪几节
      if (!(await dlg.locator('[data-redo-badge]').getByText('结论没变').count()))
        errors.push('诊断报告：按提问重出的一版上方没有「结论没变」')
      const cmpTab = dlg.getByRole('radio', { name: '对比上一份' })
      if (!(await cmpTab.count())) errors.push('诊断报告：没有「对比上一份」')
      else {
        await cmpTab.click()
        await settle(p)
        const cmpBox = dlg.locator('[data-report-compare]')
        if (!(await cmpBox.locator('[data-compare-section="changed"]').count()))
          errors.push('诊断报告：对比上一份里没有标出改了的小节')
        if (!(await cmpBox.getByText('回应了你的 2/2 条标注').count()))
          errors.push('诊断报告：对比上一份里没写回应了几条标注')
        await check(p, '诊断报告-对比上一份', ['结论没变', '已更新'])
        await dlg.getByRole('radio', { name: '报告' }).click()
        await settle(p)
      }
      // 选中根因那段文字标注：标注能选种类，「提问 / 补充，出新一版」随之可点
      // 和阶段确认那一步（02d）一样用真实的鼠标拖选：程序化选区不会触发弹窗里的 mouseup
      await settle(p)
      // 报告加了时间线、引入点、候选方案后变长了：根因那段可能在可视区外，先滚进来再拖
      const cause = dlg.getByText('store.ts 删除最后一件时提前 return', { exact: false }).first()
      await cause.scrollIntoViewIfNeeded().catch(() => {})
      await settle(p)
      const b = await cause.boundingBox()
      if (b) {
        await p.mouse.move(b.x + 2, b.y + b.height / 2)
        await p.mouse.down()
        await p.mouse.move(b.x + b.width - 2, b.y + b.height / 2, { steps: 5 })
        await p.mouse.up()
      }
      const mark = p.getByRole('button', { name: '标注', exact: true })
      const shown = await mark.waitFor({ timeout: 3000 }).then(
        () => true,
        () => false,
      )
      if (shown) {
        await mark.click()
        if (!(await dlg.getByRole('radiogroup', { name: '标注 1 的种类' }).count()))
          errors.push('诊断报告：标注上没有「疑问 / 改方案 / 补充信息」的选择')
        await dlg.getByRole('radio', { name: '改方案' }).first().click()
        await dlg.getByLabel('标注 1 的意见').fill('顺便看看结算页的角标')
        if (await dlg.getByRole('button', { name: '提问 / 补充，出新一版' }).isDisabled())
          errors.push('诊断报告：标注了还不能点「提问 / 补充，出新一版」')
      } else errors.push('诊断报告：选中文字后没有出现「标注」按钮')
      // ADR 0046：引入点、时间线、候选方案画出来；没选的方案能一键加「改方案」意见
      // 候选方案并排成一张比较表：方案 B 是表头一列，做法写在「做法」那一行
      // 方案页里引入点收在「依据和背景」里：展开再看
      await dlg
        .getByRole('button', { name: /依据和背景/ })
        .first()
        .click()
      await settle(p)
      for (const text of ['引入于', '购物车删除重构', '角标自己轮询数量'])
        if (!(await dlg.getByText(text, { exact: false }).count())) errors.push(`诊断报告：没有显示「${text}」`)
      const useB = dlg.getByRole('button', { name: '改用方案 B' })
      if (!(await useB.count())) errors.push('诊断报告：没有「改用方案 B」')
      else {
        await useB.click()
        if (!(await dlg.getByText('方案 B：角标自己轮询数量', { exact: false }).count()))
          errors.push('诊断报告：点「改用方案 B」后标注里没有这一条')
      }
      await check(p, '诊断报告-审阅弹窗', ['诊断报告', '候选方案'])
      // 调用栈树（设计稿 2026-11-13）：方案页画在正文里，选定的方案 A 标在出错点上，旁支收起
      {
        const tree = dlg.locator('.md-calltree').first()
        if (!(await tree.count())) errors.push('诊断报告：方案页没有画调用栈树')
        else {
          await tree.scrollIntoViewIfNeeded()
          await settle(p)
          for (const text of ['出错点', '改这里 · 方案 A', '事件 cart:change', '＋2 个旁支'])
            if (!(await tree.getByText(text, { exact: false }).count())) errors.push(`调用栈树：没有显示「${text}」`)
          await check(p, '诊断报告-调用栈树', ['改在调用栈的哪里'])
        }
      }
      // 整体意见框就是对话输入框（用户 2026-11-05 要的）：能粘贴、拖进、从「+」引入日志文件和图片
      const overallBox = dlg.getByRole('textbox', { name: '整体意见' })
      if ((await overallBox.getAttribute('contenteditable').catch(() => null)) !== 'true')
        errors.push('诊断报告：整体意见框不是对话输入框')
      if (!(await dlg.getByRole('button', { name: '添加文件、图片或引用' }).count()))
        errors.push('诊断报告：整体意见框没有引入文件、图片的「+」')
      // 切到第 1 版：只读，按钮收起
      await verPick.click()
      await p.getByRole('option', { name: /^第 1 版/ }).click()
      await settle(p)
      if (
        await dlg
          .getByRole('button', { name: '确认方案，开始修' })
          .isVisible()
          .catch(() => false)
      )
        errors.push('诊断报告：切到旧的一版还能确认')
      await check(p, '诊断报告-旧版只读')
      // 取消修复：先确认，确认后弹窗关掉，对话里记一行「你取消了…」，不再等确认
      await verPick.click()
      await p.getByRole('option', { name: /^第 1\.1 版/ }).click()
      await settle(p)
      const cancel = dlg.getByRole('button', { name: '取消修复' })
      if (!(await cancel.count())) errors.push('诊断报告：最新一版没有「取消修复」')
      else {
        await cancel.click()
        const ask = p.getByRole('dialog', { name: '取消这次修复？' })
        await ask.waitFor({ timeout: 5000 }).catch(() => errors.push('诊断报告：点「取消修复」没有先弹确认框'))
        await check(p, '诊断报告-取消修复确认')
        await ask.getByRole('button', { name: '不修了' }).click()
        await childView(p)
          .getByText('你取消了诊断报告第 1.1 版', { exact: false })
          .waitFor({ timeout: 10000 })
          .catch(() => errors.push('诊断报告：取消后对话里没有「你取消了诊断报告第 1.1 版」那一行'))
        if (await p.getByRole('button', { name: '确认方案，开始修' }).count())
          errors.push('诊断报告：取消后审阅弹窗还开着')
        if (await childView(p).getByText('等你查看报告').count())
          errors.push('诊断报告：取消后交报告那一行还写着「等你查看报告」')
        // 报告入口只在消息流里（用户 2026-11-07 定）：输入框上方不再有诊断报告那一行；
        // 消息流里同一个 Bug 只有一张报告卡片（最新一份），不修了的那份描红边，状态写「不修了」
        if (await childView(p).locator('[data-status-row="bug-report"]').count())
          errors.push('诊断报告：输入框上方的状态栏里还有诊断报告那一行')
        const cards = childView(p).locator('.proc-list').getByRole('button', { name: '查看报告' })
        await cards
          .first()
          .waitFor({ timeout: 5000 })
          .catch(() => errors.push('诊断报告：不再等确认后，消息流里没有报告卡片'))
        if ((await cards.count()) > 1) errors.push('诊断报告：同一个 Bug 在消息流里列了不止一张报告卡片')
        if (!(await childView(p).locator('.proc-list .border-danger\\/60').getByText('不修了').count()))
          errors.push('诊断报告：不修了的那份卡片没有红色边框')
        await check(p, '诊断报告-消息流卡片')
      }
      await p.keyboard.press('Escape')
    }
    await p.evaluate(([k, raw]) => (raw ? localStorage.setItem(k, raw) : localStorage.removeItem(k)), [key, saved])
    await p.reload()
    await backToTask()
  }

  // 名下的工作流运行（不是子对话）：运行区里子对话那几行下面、隔一条分割线，一次运行一张卡片；
  // 节点等确认时确认就在卡片上做（查看结果、追问、交给父对话）
  {
    // 真的让一个父对话起工作流、「方案」节点交了阶段报告停在确认上；第 1 版把 Q2 改成「先不补」交回去，
    // 节点重出第 2 版又停在确认上（塞进数据的确认点不动）
    const cart = (await api.api.call('GET', '/tasks?all=1')).find((t) => t.title.includes('购物车右上角'))
    const reports = JSON.parse(readFileSync(path.join(import.meta.dirname, 'seed/stage-reports.json'), 'utf8'))
    const { parent: owner, kid } = await childStageConfirm(api.api, {
      projectId: cart.projectId,
      agentId: cart.agentId,
      parentAgentId: 'demo-orchestrator',
      nodeTitle: '方案',
      title: '角标订阅购物车数据',
      text: '先读了 CartBadge.tsx，再核对购物车 store 的广播。',
      reports: [reports[0]],
    })
    // 退回重出时面板给的要求里没有节点的指令：假 CLI 认出那句话，照这份清单交第 2 版
    {
      const replies = path.join(api.api.tmp, 'home/.fake-cli-replies')
      mkdirSync(replies, { recursive: true })
      writeFileSync(
        path.join(replies, 'redo-report.json'),
        JSON.stringify([{ tool: 'submit_report', args: reports[1] }]),
      )
    }
    const firstAsk = kid.requests.find((r) => r.kind === 'confirm')
    await api.api.call('POST', `/tasks/${kid.id}/requests/${firstAsk.id}`, { allow: true, picks: { Q2: 'B' } })
    await api.api.waitFor(
      async () => {
        const t = await api.api.call('GET', `/tasks/${kid.id}`)
        return t.requests.some((r) => r.kind === 'confirm' && r.id !== firstAsk.id) ? t : null
      },
      { label: '「方案」重出第 2 版后的阶段确认', timeout: 60000 },
    )
    await p.goto(`${base}#/projects/${encodeURIComponent(owner.projectId)}/${encodeURIComponent(owner.id)}`)
    const row = p.locator('[role="group"][aria-label="工作流运行"] [data-run-card]').first()
    await row.scrollIntoViewIfNeeded().catch(() => {})
    await row.waitFor({ timeout: 8000 }).catch(() => errors.push('工作流栏：运行区里没有名下工作流运行的卡片'))
    if (await row.count()) {
      for (const label of ['查看结果', '追问', '交给父对话'])
        if (!(await row.locator('button', { hasText: label }).count()))
          errors.push(`工作流栏：等确认的运行没有「${label}」`)
      await check(p, '工作流栏-等确认', ['角标订阅购物车数据', '「方案」等你确认'])
      await row.locator('button', { hasText: '追问' }).click()
      await p
        .getByPlaceholder('想先问清楚什么？（只回答，不改结果）')
        .waitFor({ timeout: 5000 })
        .catch(() => errors.push('工作流栏：点「追问」没有弹出输入框'))
      await check(p, '工作流栏-追问')
      await p.keyboard.press('Escape')
      await row.locator('button', { hasText: '查看结果' }).click()
      await p
        .getByRole('button', { name: '确认', exact: true })
        .waitFor({ timeout: 5000 })
        .catch(() => errors.push('工作流栏：点「查看结果」没有打开审阅弹窗'))
      // 演示里「方案」节点交了阶段报告（scripts/ui/seed/stage-reports.json）：按报告分区画，第 2 版在等确认
      await check(p, '工作流栏-查看结果', ['需要你决定', '这次要不要补单测', '第 2 版', '偏离原话', '和你的原话不一致'])
      await p.keyboard.press('Escape')
      // 流程图节点详情底部常驻的阶段报告入口（用户 2026-11-25 要求：确认后也能随时看每一版）
      await row.getByText('角标订阅购物车数据').first().click()
      await p
        .getByRole('tab', { name: '流程图' })
        .last()
        .click()
        .catch(() => {})
      const bar = p.locator('[data-stage-report]').first()
      if (
        !(await bar.waitFor({ timeout: 5000 }).then(
          () => true,
          () => false,
        ))
      )
        errors.push('阶段报告入口：流程图节点详情里没有常驻的报告入口')
      else {
        await bar.getByRole('button', { name: '第 1 版', exact: true }).click()
        const dlg = p.getByRole('dialog')
        await dlg.waitFor()
        await check(p, '阶段报告入口-看第 1 版', ['这一版你改了决策', '只能查看'])
        if (await dlg.getByRole('button', { name: '确认', exact: true }).isVisible())
          errors.push('阶段报告入口：只看的弹窗里不该有「确认」按钮')
        // 只读时不再教人「选中左边的文字点标注」，也不摆点不动的整体意见框（用户 2026-11-26）
        if (await dlg.getByText('选中左边的文字，点「标注」写下要改的地方').count())
          errors.push('阶段报告入口：只看的弹窗里还提示选中文字标注')
        if (await dlg.getByPlaceholder('整体意见（可选）').isVisible())
          errors.push('阶段报告入口：只看的弹窗里还摆着整体意见框')
        await p.keyboard.press('Escape')
        // 等确认的那一版：报告栏上就是「查看结果」，点开能标注、能确认；同一份确认不再浮在输入框上方叠住报告栏
        const go = bar.getByRole('button', { name: '查看结果', exact: true })
        if (!(await go.count())) errors.push('阶段报告入口：等确认时报告栏上没有「查看结果」')
        if (await p.locator('[role="alertdialog"]').filter({ hasText: '看一下结果再继续' }).count())
          errors.push('阶段报告入口：节点详情里有报告栏时，同一份确认还浮在输入框上方')
        await bar.scrollIntoViewIfNeeded()
        await check(p, '阶段报告入口-报告栏等确认', ['等你确认', '查看结果'])
        if (await go.count()) {
          await go.click()
          const review = p.getByRole('dialog')
          await review
            .getByRole('button', { name: '确认', exact: true })
            .waitFor({ timeout: 5000 })
            .catch(() => errors.push('阶段报告入口：点「查看结果」打开的弹窗不能确认'))
          // 选中正文里的一段文字：浮出「标注」按钮，点了右栏多一条
          const target = review.locator('[data-review-doc] p').first()
          await target.scrollIntoViewIfNeeded()
          const box = await target.boundingBox()
          if (box) {
            await p.mouse.move(box.x + 4, box.y + box.height / 2)
            await p.mouse.down()
            await p.mouse.move(box.x + Math.min(box.width - 4, 160), box.y + box.height / 2, { steps: 8 })
            await p.mouse.up()
          }
          const mark = review.getByRole('button', { name: '标注', exact: true })
          await mark
            .waitFor({ timeout: 3000 })
            .catch(() => errors.push('阶段报告入口：在等确认的报告里选中文字没有浮出「标注」'))
          if (await mark.count()) {
            await mark.click()
            await review
              .getByLabel('标注 1 的意见')
              .waitFor({ timeout: 3000 })
              .catch(() => errors.push('阶段报告入口：点「标注」后右栏没有多一条'))
          }
          await check(p, '阶段报告入口-等确认可标注', ['确认 · 交回 1 条标注'])
          // 只有一个「确认」：标注全删掉后它才是真正确认（用户 2026-11-27 定）
          if (await review.getByRole('button', { name: '删除标注' }).count()) {
            await review.getByRole('button', { name: '删除标注' }).first().click()
            if (!(await review.getByRole('button', { name: '确认', exact: true }).count()))
              errors.push('阶段报告入口：删掉全部标注后按钮没回到「确认」')
          }
          await p.keyboard.press('Escape')
          // 关了再点一次照样打开；在报告栏里确认后弹窗关掉，按钮回到只看的「查看报告」
          await go.click()
          await review.getByRole('button', { name: '确认', exact: true }).click()
          // 确认后运行真的往下走，流程图跟到下一个节点：点回「方案」节点再看它的报告栏
          await review.waitFor({ state: 'detached', timeout: 8000 }).catch(() => {})
          await p
            .locator('.react-flow__node', { hasText: '方案' })
            .first()
            .click()
            .catch(() => errors.push('阶段报告入口：确认后流程图上点不到「方案」节点'))
          await bar
            .getByRole('button', { name: '查看报告', exact: true })
            .waitFor({ timeout: 8000 })
            .catch(() => errors.push('阶段报告入口：在报告栏里确认后，报告栏没有回到只看的「查看报告」'))
          if (await review.isVisible().catch(() => false)) errors.push('阶段报告入口：确认后审阅弹窗还开着')
          await check(p, '阶段报告入口-报告栏已确认', ['查看报告'])
        }
      }
    }
  }

  // 子对话自己那一页：标题栏图标和右边「状态」是同一份判断。以前计划没做完的标题栏画绿勾，旁边却是黄色提示。
  // 用新开的页面：前面的用例把会话栏收起来过
  const kidPage = await page({ width: 1440, height: 900 })
  for (const [name, icon, resolved] of [
    ['计划没做完', 'circle-alert', false],
    ['做完了', 'circle-check', true],
  ]) {
    let kid
    await patchData(api.api, (db) => {
      kid = db.tasks.find((x) => x.title === '核对通知时序')
      const steps = ['done', resolved ? 'done' : 'pending'].map((status, i) => ({
        id: `s${i}`,
        title: `步骤${i}`,
        status,
      }))
      kid.plans = [{ id: 'p1', title: '', createdAt: kid.createdAt, doneAt: resolved ? kid.updatedAt : '', steps }]
      Object.assign(kid, { status: 'done', working: false, resolved })
    })
    await kidPage.goto(`${base}#/projects/${encodeURIComponent(kid.projectId)}/${encodeURIComponent(kid.id)}`)
    await kidPage.reload()
    const tab = kidPage.getByRole('tablist', { name: '对话页签' }).getByRole('tab', { name: kid.title })
    await tab.waitFor({ timeout: 10000 }).catch(() => errors.push('子对话状态：没打开子对话自己那一页'))
    const said = await kidPage
      .locator('[data-diagnosis]')
      .first()
      .innerText({ timeout: 5000 })
      .catch(() => '')
    const label = await tab
      .locator(`svg.lucide-${icon}`)
      .getAttribute('aria-label', { timeout: 3000 })
      .catch(() => null)
    if (!label || label !== said.trim())
      errors.push(`子对话状态：${name}时标题栏图标和右边「状态」对不上（图标说明「${label}」，状态「${said}」）`)
    await check(kidPage, `子对话状态-${name}`, [kid.title])
  }
})
