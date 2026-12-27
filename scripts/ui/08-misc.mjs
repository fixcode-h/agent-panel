/**
 * 界面检查分片：统一的悬停提示、计划面板、工作总结（报告树、提炼、勾选 / 合并 / 编辑、报告卡片、复制菜单）、对话总览（含 Bug 视图）、对话右上角的轮次导航。
 *
 * 这四块各自只有 8~13 步（8 + 9 + 10 + 13 = 40），固定开销（起服务端 + 开浏览器）就占掉一半：
 * 以前是四个分片、四个浏览器，现在合成一片按顺序跑，断言一条不少。
 * 每一块自己开页面（见 harness.mjs 的 page()），服务端和预置数据是共用的：改了数据的块自己收拾干净。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { runRealShard } from './harness.mjs'
import { patchData, readData, seedDemo } from './seed/load.mjs'
import { stopAll } from './seed/live.mjs'
import { openCartTask, patchDemoOnce } from './task-page.mjs'

/**
 * 和 web/src/components/ui/hint.tsx 里的 SKIP_TAGS 一致：
 * 这些原生元素的 title 是浏览器自己的语义，实现不接管，用例也不该拿它们当目标。
 */
const SKIP_TITLE_TAGS = new Set(['IFRAME', 'OPTION', 'OPTGROUP', 'TITLE', 'STYLE', 'SCRIPT'])

/** 工作总结提炼时假 CLI 的回答：三条需求、两条问题（代码行要在材料的代码改动里找得到，面板才收） */
const CODE = [
  {
    file: 'src/components/RestockButton.tsx',
    lang: 'ts',
    text: '// 到货提醒按钮\nexport function RestockButton({ productId }: { productId: string }) {\n  const [sent, setSent] = useState(false)',
  },
]
const SUMMARY_ITEMS = [
  {
    kind: 'need',
    project: '商城前台',
    topic: '角标数量',
    title: '购物车角标显示数量',
    status: 'done',
    approach: ['角标只读购物车状态，不自己请求接口'],
    content: ['角标组件接上购物车状态', '数量超过 99 显示 99+'],
    verify: ['本地点过加购、删除，数量跟着变'],
    code: CODE,
  },
  {
    kind: 'need',
    project: '商城前台',
    topic: '到货提醒',
    title: '商品详情页增加到货提醒按钮',
    status: 'doing',
    approach: ['缺货时把加购按钮换成到货提醒'],
    content: ['新增到货提醒按钮组件'],
    remaining: ['订阅接口还没接'],
  },
  {
    kind: 'need',
    project: '商城前台',
    topic: '会话状态',
    title: '登录态放进会话状态',
    status: 'done',
    approach: ['会话状态单独一个模块，购物车只依赖它的用户 id'],
    content: ['拆出会话状态模块'],
  },
  {
    kind: 'bug',
    project: '商城前台',
    topic: '角标闪成 0',
    title: '切页面时购物车角标闪成 0',
    symptom: ['从商品页切到购物车页，角标先变 0 再恢复'],
    cause: ['两个页面各请求一次数量接口', '请求没回来时角标按空状态画'],
    fix: ['数量放进购物车状态，切页面不再重新请求'],
    verify: ['来回切 20 次没有再闪'],
    code: CODE,
  },
  {
    kind: 'bug',
    project: '商城前台',
    topic: '用例过期',
    title: '购物车的旧用例跑不过',
    symptom: ['改完状态后旧用例全红'],
    cause: ['用例直接读了已经删掉的字段'],
    fix: [],
  },
]

// 页面里读写预置数据的键（见 harness.mjs 的 seedBridge；改完要整页重载才会读到，见下面的用例）
const KEY = 'agent-panel-demo-v3'

await runRealShard(import.meta.filename, async ({ base, page, check, errors, settle, api }) => {
  // 工作总结的提炼真的交给 CLI：假 CLI 照这份文件回答（挂在「每日工作总结」角色的设定里，提炼的提示词开头就是它）
  const extractFile = path.join(api.tmp, 'ui-summary-extract.md')
  writeFileSync(extractFile, '```json\n' + JSON.stringify({ items: SUMMARY_ITEMS }, null, 2) + '\n```\n')
  await seedDemo(api, (db) => {
    const base = db.agents.find((a) => a.cli === 'claude')
    db.agents.push({
      ...base,
      id: 'ui-worklog',
      name: '每日工作总结',
      origin: 'builtin:worklog',
      instructions: `你把这段时间的工作提炼成分项。REPLY_FILE(${extractFile})`,
      params: [],
    })
  })
  // ---- 统一的悬停提示（web/src/components/ui/hint.tsx）----
  {
    const p = await page({ width: 1440, height: 900 })
    await p.goto(base)
    await settle(p)

    const tooltip = p.getByRole('tooltip')

    /** 把指针停到元素正中，等提示浮层出现（悬停有 150ms 延时） */
    const hoverCenter = async (locator) => {
      const box = await locator.boundingBox()
      if (!box) return null
      await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      return box
    }
    /** 把指针挪到页面空白处，等提示消失 */
    const moveAway = async () => {
      await p.mouse.move(800, 700)
      await p.waitForTimeout(500)
    }

    // 悬停时实现会把 title 暂存到 data-hint（不然浏览器还会弹它自己那条黑条），两种写法都能定位
    const newProject = p.locator('button[title="项目设置"], button[data-hint="项目设置"]').first()
    // 侧栏的项目数据到了才有它，机器慢时比页面晚一点
    await newProject.waitFor({ timeout: 10000 }).catch(() => {})
    if (!(await newProject.count())) errors.push('提示-悬停：侧栏找不到「项目设置」按钮（项目工具标题上的齿轮）')
    else {
      // 静态 DOM 里 title 还在：界面检查和其他用例靠它定位，摘掉只在悬停那一刻发生
      if (!(await newProject.getAttribute('title'))) errors.push('提示-悬停：没悬停时 title 属性就被提前摘掉了')

      await hoverCenter(newProject)
      await tooltip
        .first()
        .waitFor({ timeout: 5000 })
        .catch(() => errors.push('提示-悬停：鼠标停上去没有出现提示浮层'))
      const text = ((await tooltip.first().textContent()) ?? '').trim()
      if (text !== '项目设置') errors.push(`提示-悬停：浮层文字是「${text}」，不是按钮的 title`)
      // 悬停期间 title 要摘掉，否则浏览器还会弹它自己那条黑条
      if (await newProject.getAttribute('title')) errors.push('提示-悬停：浮层出来了但 title 还在，原生黑条会一起出现')
      // 悬停提示不放关闭按钮
      if (await tooltip.first().getByRole('button').count()) errors.push('提示-悬停：悬停提示里不该有关闭按钮')
      await check(p, '提示-悬停出浮层')

      // 鼠标移开：自己消失，不需要点任何按钮
      await moveAway()
      if (await tooltip.count()) errors.push('提示-消失：鼠标移开后浮层没有自己消失')
      // 消失后 title 要还原：静态 DOM 回到原样，界面检查按 title 定位才不受影响
      if ((await newProject.getAttribute('title')) !== '项目设置')
        errors.push('提示-消失：移开后 title 没有还原，界面检查按 title 定位会失效')
      await check(p, '提示-移开后自动消失并还原')

      // 回来还能再出现（每次悬停都算新的一次）
      await hoverCenter(newProject)
      await tooltip
        .first()
        .waitFor({ timeout: 5000 })
        .catch(() => errors.push('提示-再次悬停：移开后再悬停没有重新出现浮层'))
      await check(p, '提示-再次悬停能再出来')

      // Esc 也能关掉（键盘用户不用非得把鼠标挪走）
      await p.keyboard.press('Escape')
      await tooltip
        .first()
        .waitFor({ state: 'detached', timeout: 3000 })
        .catch(() => errors.push('提示-Esc：按 Esc 浮层没消失'))
      await check(p, '提示-Esc关闭')
    }

    // 浮层不能挡鼠标：原生 title 从不拦点击，换成浮层后鼠标下面的按钮还得点得到
    {
      await moveAway()
      const box = await hoverCenter(newProject)
      await tooltip
        .first()
        .waitFor({ timeout: 5000 })
        .catch(() => {})
      if (box && (await tooltip.count())) {
        // 直接点触发元素自己的位置：浮层如果吃指针事件，点到的就是浮层
        await p.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
        // 项目设置弹窗是第一次打开时才加载的（App.tsx 里 lazy）：等它出来，不能只等一次渲染
        await p
          .getByRole('dialog')
          .first()
          .waitFor({ timeout: 5000 })
          .catch(() => {})
        await settle(p)
        if (!(await p.getByRole('dialog').count()))
          errors.push('提示-不吃点击：浮层挡住时点按钮没反应（浮层拦截了鼠标事件）')
        await check(p, '提示-浮层不拦点击')
        await p.keyboard.press('Escape')
        await settle(p)
      }
    }

    // disabled 的元素：原生 title 在 disabled 上也显示，换成浮层后要还在。
    // 这里的按钮常带 pointer-events: none，按坐标取元素会跳过它 —— 以前改成「没有就跳过」，
    // 结果真坏了也照样通过，所以现在找不到元素就直接算失败。
    {
      await moveAway()
      const n = await p.locator('[title][disabled]').count()
      if (!n) errors.push('提示-disabled：页面上找不到 disabled 的 title 元素，这条用例失去意义')
      else {
        const target = p.locator('[title][disabled]').first()
        const pe = await target.evaluate((el) => getComputedStyle(el).pointerEvents)
        const shown = await hoverCenter(target)
        const ok = await tooltip
          .first()
          .waitFor({ timeout: 5000 })
          .then(() => true)
          .catch(() => false)
        if (!ok)
          errors.push(
            `提示-disabled：disabled 的元素上没有出现提示（pointer-events=${pe}，这正是按坐标取元素会踩的坑）`,
          )
        if (shown && ok) await check(p, '提示-disabled元素')
        await moveAway()
      }
    }

    // 长文字：浮层不冒出视口、不超过最大宽度。
    // 和 disabled 那条一样，找不到目标就算失败：以前「没有就跳过」会让这条用例在改版后静默通过。
    {
      await moveAway()
      // 挑页面上最长的一个 title：不写死某个元素，界面改版后换地方也照样能测到
      // 要跳过的标签名作为参数传进去：p.evaluate 在浏览器里跑，读不到这里的常量
      const target = await p.evaluate(
        (skipTags) => {
          const skip = new Set(skipTags)
          const all = [...document.querySelectorAll('[title]')]
          let best = null
          let bestLen = 0
          all.forEach((el, i) => {
            const text = el.getAttribute('title') ?? ''
            if (text.length <= 30 || skip.has(el.tagName)) return
            if (text.length > bestLen) {
              bestLen = text.length
              best = i
            }
          })
          return best === null ? null : { index: best, len: bestLen }
        },
        [...SKIP_TITLE_TAGS],
      )
      if (!target) errors.push('提示-长文字：页面上找不到长度超过 30 的 title 元素，这条用例失去意义')
      else {
        // 元素可能在滚动容器外面：先滚进视口再悬停，不能因此跳过
        const el = p.locator('[title]').nth(target.index)
        await el.scrollIntoViewIfNeeded()
        await settle(p)
        const box = await el.boundingBox()
        if (!box) errors.push('提示-长文字：滚动后仍然量不到目标元素')
        else {
          await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
          await p.waitForTimeout(500)
          const tb = await tooltip
            .first()
            .boundingBox()
            .catch(() => null)
          if (!tb) errors.push('提示-长文字：悬停长文案元素没有出现提示浮层')
          else {
            if (tb.width > 321) errors.push(`提示-长文字：浮层宽 ${tb.width}，超过 320`)
            if (tb.x < 0 || tb.x + tb.width > 1441)
              errors.push(`提示-长文字：浮层跑出视口（x=${tb.x}, 宽=${tb.width}）`)
            // 长文案要真的换行：只允许它比最大宽度窄，不能撑开成一整行横贯页面
            await check(p, '提示-长文字')
          }
        }
        await moveAway()
      }
    }

    // 窄屏：浮层不能被视口切掉
    {
      await p.setViewportSize({ width: 390, height: 780 })
      await settle(p)
      await p.mouse.move(200, 700)
      await p.waitForTimeout(300)
      const box = await hoverCenter(p.locator('[title]').first())
      if (box) {
        await p.waitForTimeout(500)
        const tb = await tooltip
          .first()
          .boundingBox()
          .catch(() => null)
        if (tb && (tb.x < -1 || tb.x + tb.width > 391))
          errors.push(`提示-窄屏：浮层超出视口（x=${tb.x}, 右=${tb.x + tb.width}）`)
        await check(p, '提示-窄屏')
      }
      await p.setViewportSize({ width: 1440, height: 900 })
      await settle(p)
    }

    // 弹窗里的帮助问号：浮层必须贴着它。
    // 弹窗用 -translate-x-1/2 居中，position: fixed 的包含块会跟着变；
    // 浮层如果还渲染在弹窗内部，算好的视口坐标就会被相对弹窗解释，偏到别处甚至被裁掉。
    {
      await moveAway()
      await p.goto(base)
      await settle(p)
      // 右键侧栏顶上的项目切换器是当前项目的操作菜单（原来是项目树行上的右键菜单）
      await p.locator('[data-project-switcher]').click({ button: 'right' })
      await p
        .getByRole('menuitem', { name: '项目设置' })
        .first()
        .click()
        .catch(() => errors.push('提示-弹窗内对齐：打不开项目设置'))
      // 项目设置弹窗第一次打开时才加载：等弹窗里的内容出来
      const help = p.getByRole('img', { name: '说明' }).first()
      await help.waitFor({ timeout: 5000 }).catch(() => {})
      await settle(p)
      if (!(await help.count())) errors.push('提示-弹窗内对齐：弹窗里没有帮助问号')
      else {
        await help.scrollIntoViewIfNeeded()
        // 弹窗有入场动画（-translate 从缩放/位移过来），动画过程中量位置会读到中间态，先等它播完
        await settle(p)
        await p.waitForTimeout(300)
        // 先把指针挪到别处再移回来：悬停提示要求「指针刚动过」，停在原地重复 hover 不会触发 pointermove
        await p.mouse.move(900, 150)
        await p.waitForTimeout(250)
        await help.hover()
        const appeared = await tooltip
          .first()
          .waitFor({ timeout: 5000 })
          .then(() => true)
          .catch(() => false)
        if (!appeared) errors.push('提示-弹窗内对齐：弹窗里的问号没有出现提示')
        else {
          // 弹窗打开时不能残留上一个页面的提示：内容会和眼前的界面无关
          const tips = await tooltip.count()
          if (tips > 1) errors.push(`提示-弹窗内对齐：同时有 ${tips} 个提示浮层（弹窗打开时上一个没关掉）`)
          // 浮层也是定位后再显形，等它稳定下来再量
          await settle(p)
          await p.waitForTimeout(150)
          // 必须量「真的被悬停的那个问号」：弹窗里有好几个说明问号，直接取第一个会和浮层配不上对。
          // 做法是拿浮层的水平位置反查：浮层默认与触发元素左对齐，取水平距离最近的那个问号。
          const m = await p.evaluate(() => {
            const t = document.querySelector('[role="tooltip"]')
            if (!t) return null
            const tr = t.getBoundingClientRect()
            const helps = [...document.querySelectorAll('[role="img"][aria-label="说明"]')]
            if (!helps.length) return null
            let best = null
            let bestGap = Infinity
            for (const h of helps) {
              const hr = h.getBoundingClientRect()
              // 只考虑竖直方向上挨着浮层的那个（浮层在它上方或下方 40px 内）
              const dy = Math.min(Math.abs(hr.top - tr.bottom), Math.abs(hr.bottom - tr.top))
              if (dy > 60) continue
              const gap = Math.abs(hr.x - tr.x)
              if (gap < bestGap) {
                bestGap = gap
                best = hr
              }
            }
            if (!best) return null
            return { hx: best.x, hy: best.y, tx: tr.x, ty: tr.y, th: tr.height, tw: tr.width }
          })
          if (!m) errors.push('提示-弹窗内对齐：量不到位置（找不到被悬停的问号或浮层）')
          else {
            // 浮层默认在问号上方、左对齐：水平差应在几个像素内
            const dx = Math.abs(m.tx - m.hx)
            // 垂直方向：浮层底边在问号上方 6px 左右；放不下会翻到下方，这里只要求别偏出太多
            const gapAbove = m.hy - (m.ty + m.th)
            const gapBelow = m.ty - m.hy
            if (dx > 8)
              errors.push(
                `提示-弹窗内对齐：浮层水平偏了 ${Math.round(dx)}px（问号 x=${Math.round(m.hx)}，浮层 x=${Math.round(m.tx)}）`,
              )
            if (gapAbove > 40 && gapBelow > 40)
              errors.push(
                `提示-弹窗内对齐：浮层离问号太远（上方 ${Math.round(gapAbove)}px，下方 ${Math.round(gapBelow)}px）`,
              )
            await check(p, '提示-弹窗内对齐')
          }
        }
      }
      await p.keyboard.press('Escape')
      await settle(p)
    }

    // 同屏只能有一个提示浮层
    {
      await moveAway()
      await hoverCenter(p.locator('button[title="项目设置"], button[data-hint="项目设置"]').first())
      await p.waitForTimeout(400)
      const second = p.locator('button[title="更多"], button[data-hint="更多"]').first()
      if (await second.count()) await hoverCenter(second)
      await p.waitForTimeout(500)
      const n = await tooltip.count()
      if (n > 1) errors.push(`提示-同屏：同时出现了 ${n} 个提示浮层`)
      await check(p, '提示-同屏只有一个')
    }

    // 滚动时悬停提示要关掉：滚轮滚动没有 pointermove，指针已不在元素上，浮层不能挂着（原生 title 一滚就没）。
    // 别的容器滚动（另一栏对话自动往下滚）不能把这边的提示关掉。
    {
      await moveAway()
      await p.evaluate(() => {
        const box = (id, top) => {
          const el = document.createElement('div')
          el.id = id
          el.style.cssText = `position:fixed;left:600px;top:${top}px;width:240px;height:160px;overflow:auto;z-index:60;background:var(--bg)`
          el.innerHTML = `<button title="${id}-提示" style="margin:40px">${id}</button><div style="height:1200px"></div>`
          document.body.append(el)
        }
        box('hint-scroll-a', 120)
        box('hint-scroll-b', 320)
      })
      const target = p.locator('#hint-scroll-a button')
      // 别处的容器滚了：提示还在
      await hoverCenter(target)
      await tooltip
        .first()
        .waitFor({ timeout: 5000 })
        .catch(() => errors.push('提示-滚动：滚动用例里的按钮悬停没出提示'))
      await p.evaluate(() => (document.getElementById('hint-scroll-b').scrollTop = 200))
      await p.waitForTimeout(300)
      if (!(await tooltip.count())) errors.push('提示-滚动：别的容器滚动也把这边的提示关掉了')
      // 指针所在的容器滚了：提示关掉
      await p.mouse.wheel(0, 300)
      await tooltip
        .first()
        .waitFor({ state: 'detached', timeout: 3000 })
        .catch(() => errors.push('提示-滚动：滚动外层容器后悬停提示没有消失'))
      await check(p, '提示-滚动后关闭')
      await p.evaluate(() => {
        document.getElementById('hint-scroll-a')?.remove()
        document.getElementById('hint-scroll-b')?.remove()
      })
    }
  }

  // ---- 计划面板 ----
  {
    const p = await page({ width: 1440, height: 900 })
    await p.goto(base + '#/schedules')
    // 默认是周视图（照设计稿）：先看日历和右侧详情，再切到「列表」检查按状态分组的卡片
    await check(p, '计划周视图', ['计划', '本周', '第', '新建计划', '接下来', '运行记录', '现在运行一次'])
    if (!(await p.getByRole('region', { name: '周视图' }).count())) errors.push('计划周视图：没有「周视图」区域')
    if (!(await p.getByRole('complementary', { name: '计划详情' }).count()))
      errors.push('计划周视图：宽屏右侧没有「计划详情」面板')

    // 详情面板直接改（照设计稿）：没改时「保存」不可点；改了要做什么、选「到某天」结束后保存，
    // 走和编辑弹窗同一套校验——结束日期早于第一次执行时拦下并提示
    {
      const detail = p.getByRole('complementary', { name: '计划详情' })
      const saveBtn = detail.getByRole('button', { name: '保存', exact: true })
      // 演示预置的运行记录：跑完的写耗时（72 秒 → 1:12），启动失败的给「AI 分析」
      await check(p, '计划详情-运行记录', ['1:12', '0:58', '失败 · AI 分析'])
      if (!(await saveBtn.isDisabled())) errors.push('计划详情：没改动时「保存」也能点')
      await detail.getByLabel('要做什么').fill('总结今天做的工作，列出明天要接着做的事')
      if (await saveBtn.isDisabled()) errors.push('计划详情：改了要做什么之后「保存」还是不能点')
      const ymdOf = (ms) => {
        const d = new Date(ms)
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      }
      const endGroup = detail.getByRole('radiogroup', { name: '结束' })
      await endGroup.getByRole('radio', { name: '到某天' }).click()
      const endInput = detail.getByLabel('结束日期')
      await endInput.waitFor({ timeout: 3000 }).catch(() => errors.push('计划详情：选「到某天」后没有出现结束日期'))
      // 结束日期早于第一次执行：保存被拦下，原因直接显示
      await endInput.fill(ymdOf(Date.now() - 2 * 86_400_000))
      await saveBtn.click()
      await p
        .getByText('结束日期早于第一次执行，计划一次也不会执行')
        .first()
        .waitFor({ timeout: 5000 })
        .catch(() => errors.push('计划详情：结束日期早于第一次执行时没有拦下保存'))
      const endDate = ymdOf(Date.now() + 10 * 86_400_000)
      await endInput.fill(endDate)
      // 提示在右下角（299331a）：上一次拦下的出错提示正好压在详情栏的「保存」上，先关掉再点，和用户的操作一样
      await p
        .getByRole('region', { name: /Notifications/ })
        .getByRole('button', { name: '关闭' })
        .first()
        .click({ timeout: 3000 })
        .catch(() => {})
      await saveBtn.click()
      await p
        .getByText('计划已保存')
        .first()
        .waitFor({ timeout: 5000 })
        .catch(() => errors.push('计划详情：保存后没有提示「计划已保存」'))
      await p
        .waitForFunction((btn) => btn?.disabled, await saveBtn.elementHandle(), { timeout: 5000 })
        .catch(() => errors.push('计划详情：保存后「保存」还能点（改动没有落下）'))
      const stored = await p.evaluate((key) => {
        const db = JSON.parse(localStorage.getItem(key) || '{}')
        const s = (db.schedules || []).find((x) => x.name === '今日工作')
        return s ? { endDate: s.endDate, prompt: s.prompt } : null
      }, KEY)
      if (stored?.endDate !== endDate) errors.push(`计划详情：结束日期没有存下来（${JSON.stringify(stored)}）`)
      if (stored?.prompt !== '总结今天做的工作，列出明天要接着做的事')
        errors.push(`计划详情：要做什么没有存下来（${JSON.stringify(stored)}）`)
      await check(p, '计划详情-保存后', ['到某天', '接下来'])

      // 有没保存的改动时切到列表：先确认，确认放弃才切过去
      await detail.getByLabel('要做什么').fill('改到一半')
      await p.getByRole('radiogroup', { name: '视图' }).getByRole('radio', { name: '列表' }).click()
      const discard = p.getByRole('dialog').filter({ hasText: '放弃没有保存的改动？' })
      await discard.waitFor({ timeout: 3000 }).catch(() => errors.push('计划详情：有未保存的改动时切走没有确认'))
      if (await discard.count()) await discard.getByRole('button', { name: '放弃改动' }).click()
      await p.getByRole('radiogroup', { name: '视图' }).getByRole('radio', { name: '周' }).click()
    }

    // 周视图的直接操作：拖动还没到的那一次改时间（每天的计划只换时分）、拖底边改时长，都按半小时对齐；
    // 空白格右键是「在某时新建计划」，点了弹出新建窗口，时长默认一小时
    {
      const stored = (n) =>
        p.evaluate(
          ([key, name]) => (JSON.parse(localStorage.getItem(key) || '{}').schedules || []).find((x) => x.name === name),
          [KEY, n],
        )
      const occ = p.locator('[data-occ="今日工作"]').last()
      const before = await stored('今日工作')
      const slot = (await p.locator('[data-slot]').nth(1).boundingBox())?.height ?? 0
      // 周视图打开时滚到「现在的前一小时」：凌晨跑检查时 19:00 那一块在滚动区外面，按坐标拖会落空（检查时好时坏）。
      // 先把它滚到可视区中间再取位置：只滚进可视区的话它贴着底边，往下拖两格就进了底部的自动滚动区，多滚出一格
      await occ.evaluate((el) => el.scrollIntoView({ block: 'center' })).catch(() => {})
      const box = await occ.boundingBox()
      if (!box || !slot) errors.push('计划拖动：周视图里找不到「今日工作」或时间格')
      else {
        await p.mouse.move(box.x + box.width / 2, box.y + 8)
        await p.mouse.down()
        await p.mouse.move(box.x + box.width / 2, box.y + 8 + slot * 2, { steps: 8 })
        await p.mouse.up()
        await p
          .waitForFunction(
            ([key, at]) =>
              (JSON.parse(localStorage.getItem(key) || '{}').schedules || []).find((x) => x.name === '今日工作')?.at !==
              at,
            [KEY, before.at],
            { timeout: 5000 },
          )
          .catch(() => {})
        const moved = await stored('今日工作')
        const hour = (iso) => new Date(iso).getHours() + new Date(iso).getMinutes() / 60
        if (hour(moved.at) - hour(before.at) !== 1)
          errors.push(`计划拖动：往下拖两格应该晚一小时（${before.at} → ${moved.at}）`)
        if (Date.parse(moved.at) - Date.parse(before.at) > 86_400_000)
          errors.push(`计划拖动：每天的计划拖了最后一格，下一次被推到了好几天后（${moved.at}）`)
        await p
          .locator('[data-occ="今日工作"]')
          .last()
          .scrollIntoViewIfNeeded()
          .catch(() => {})
        const b2 = await p.locator('[data-occ="今日工作"]').last().boundingBox()
        await p.mouse.move(b2.x + b2.width / 2, b2.y + b2.height - 2)
        await p.mouse.down()
        await p.mouse.move(b2.x + b2.width / 2, b2.y + b2.height - 2 + slot, { steps: 6 })
        await p.mouse.up()
        await p.waitForTimeout(500)
        const resized = await stored('今日工作')
        if (resized.durationMin !== moved.durationMin + 30)
          errors.push(`计划拉伸：拖底边一格应该多半小时（${moved.durationMin} → ${resized.durationMin}）`)
      }
      const cell = await p.locator('[data-slot="10:30"]').nth(5).boundingBox()
      await p.mouse.click(cell.x + cell.width / 2, cell.y + cell.height / 2, { button: 'right' })
      const item = p.getByRole('menuitem', { name: /在 周六 10:30 新建计划/ })
      await item
        .waitFor({ timeout: 3000 })
        .catch(() => errors.push('计划右键：空白格右键没有「在 周六 10:30 新建计划」'))
      await check(p, '计划周视图-右键新建')
      if (await item.count()) {
        await item.click()
        const dlg = p.getByRole('dialog').filter({ hasText: '新建计划' })
        await check(p, '计划周视图-右键新建弹窗', ['时长', '1 小时', '不重复'])
        await dlg.getByRole('button', { name: '取消' }).click()
      }
    }
    /** 切到列表视图：视图记在本机，重载后还在列表；每次都点一下更稳 */
    const listView = async () => {
      await p.getByRole('radiogroup', { name: '视图' }).getByRole('radio', { name: '列表' }).click()
      await p.getByRole('region', { name: '计划概览' }).or(p.getByText('还没有计划')).first().waitFor({ timeout: 5000 })
    }
    await p.getByRole('radiogroup', { name: '视图' }).getByRole('radio', { name: '月' }).click()
    await check(p, '计划月视图', ['本月', '今日工作'])
    await listView()
    // 页头一条概览（下一次是谁、什么时候，待执行 / 出过问题计数），下面按四组列卡片
    await check(p, '计划列表', [
      '计划',
      '今日工作',
      '新建计划',
      '下一次执行',
      '待执行',
      '出过问题',
      '即将执行',
      '下次执行',
      '每天',
    ])
    // 概览用 aria-label 标识区域，不是可见文字
    if (!(await p.getByRole('region', { name: '计划概览' }).count())) errors.push('计划列表：没有「计划概览」区域')

    /** 分组标题（h2 的文字里带着数量） */
    const groupHeading = (name) => p.getByRole('heading', { name: new RegExp(`^${name}`) })
    /** 某一组的卡片里看到的文字（空白压成一行，方便断言） */
    const groupText = async (name) =>
      (await p.locator('section').filter({ hasText: name }).first().innerText()).replace(/\s+/g, ' ')
    /** 组标题上的数量 */
    const groupCount = async (name) => {
      const h = groupHeading(name).first()
      await h.waitFor({ timeout: 5000 })
      const text = (await h.innerText()).replace(/\s+/g, ' ').trim()
      return Number(text.slice(name.length).trim())
    }

    // 即将执行：预置的今日工作在最上面，下次执行写清绝对时间和相对时间
    if ((await groupCount('即将执行')) !== 1) errors.push('计划列表：「即将执行」组的数量不是 1')
    const upcoming = await groupText('即将执行')
    if (!/下次执行/.test(upcoming)) errors.push('计划列表：卡片上没有「下次执行」')
    if (!/19:00/.test(upcoming)) errors.push('计划列表：今日工作没有显示 19:00 这个时间')
    if (!/（[^）]*(后|到点)[^）]*）/.test(upcoming))
      errors.push(`计划列表：下次执行没有相对时间：${upcoming.slice(0, 80)}`)

    // 新建：弹窗分「什么时候跑 / 跑什么 / 在哪跑 / 更多设置」四段；默认已按「今日工作」填好
    await p.getByRole('button', { name: '新建计划' }).click()
    const dlg = p.getByRole('dialog')
    await check(p, '新建计划', [
      '填入「今日工作」模板',
      '执行时间',
      '重复',
      '用哪个角色',
      '在哪个项目里执行',
      '到点后执行的对话内容',
    ])
    const name = await dlg.getByLabel('名称').inputValue()
    if (name !== '今日工作') errors.push(`新建计划：名称默认是「${name}」，不是「今日工作」`)
    /** 重复规则是分段单选：当前选中的那一项 */
    const repeatGroup = dlg.getByRole('radiogroup', { name: '重复' })
    const checkedRepeat = async () => (await repeatGroup.getByRole('radio', { checked: true }).innerText()).trim()
    if ((await checkedRepeat()) !== '每天') errors.push(`新建计划：重复默认不是「每天」（${await checkedRepeat()}）`)
    const atValue = await dlg.getByLabel('执行时间').inputValue()
    if (!/^\d{4}-\d{2}-\d{2}T19:00$/.test(atValue)) errors.push(`新建计划：执行时间默认不是 19:00（${atValue}）`)
    // 实时预览：保存后会什么时候、在哪个项目新建对话
    if (!(await dlg.getByText(/保存后：.+新建一个对话/).count()))
      errors.push('新建计划：没有显示「保存后会在哪里新建对话」的预览')
    // 执行时间改到过去：预览要说明保存后会记为错过，不能承诺新建对话（和服务端 pickDue 同一口径）
    const past = new Date(Date.now() - 2 * 86_400_000)
    const pad = (n) => String(n).padStart(2, '0')
    await dlg
      .getByLabel('执行时间')
      .fill(`${past.getFullYear()}-${pad(past.getMonth() + 1)}-${pad(past.getDate())}T09:00`)
    await dlg
      .getByText(/这个时间已经过去/)
      .waitFor({ timeout: 3000 })
      .catch(() => errors.push('新建计划：执行时间改到过去后，预览没有提示会记为错过'))
    // 改乱之后一键填回模板（同时把上面改过去的执行时间填回 19:00）
    await dlg.getByLabel('名称').fill('随便写')
    await repeatGroup.getByRole('radio', { name: '不重复' }).click()
    await dlg.getByRole('button', { name: '填入「今日工作」模板' }).click()
    if ((await dlg.getByLabel('名称').inputValue()) !== '今日工作') errors.push('填入模板：名称没有填回「今日工作」')
    if ((await checkedRepeat()) !== '每天') errors.push('填入模板：重复没有填回「每天」')

    // 每周：切到「每周」后出现星期多选，默认选上执行时间那天，可以再勾几天（多选）
    await repeatGroup.getByRole('radio', { name: '每周' }).click()
    const weekdays = dlg.getByRole('group', { name: '每周哪几天' })
    await weekdays.waitFor({ timeout: 3000 }).catch(() => errors.push('新建计划：选「每周」后没有出现星期选择'))
    if (await weekdays.count()) {
      const pressed = await weekdays.getByRole('button', { pressed: true }).count()
      if (pressed !== 1) errors.push(`新建计划：每周默认应该选中执行时间那天（实际 ${pressed} 天）`)
      for (const day of ['周一', '周三', '周五']) {
        await weekdays
          .getByRole('button', { name: day, exact: true })
          .click()
          .catch(() => errors.push(`新建计划：星期选择里没有「${day}」`))
      }
    }
    await dlg.getByLabel('名称').fill('下午茶提醒')
    await dlg.getByLabel('到点后执行的对话内容').fill('提醒大家喝水和起来走走')
    await dlg.getByRole('button', { name: '保存' }).click()
    await dlg.waitFor({ state: 'hidden', timeout: 15000 }).catch(() => errors.push('新建计划：保存后弹窗没有关上'))
    await check(p, '新建后', ['下午茶提醒'])
    // 每周计划的徽标：卡片上看得到「每周」，不再显示成「每天」或「单次」
    const weeklyCard = p.locator('li[data-surface]', { hasText: '下午茶提醒' })
    const weeklyText = await weeklyCard.innerText().catch(() => '')
    if (!weeklyText.includes('每周')) errors.push(`新建计划：每周计划的徽标不是「每周」（${weeklyText.slice(0, 80)}）`)
    if (weeklyText.includes('单次')) errors.push('新建计划：每周计划还显示「单次」徽标')

    const row = p.locator('li[data-surface]', { hasText: '下午茶提醒' })
    // 编辑收在「计划操作」菜单里：改完名字列表跟着变
    await row.getByRole('button', { name: '计划操作' }).click()
    await p.getByRole('menuitem', { name: '编辑' }).click()
    await p.getByRole('dialog').getByLabel('名称').fill('下午茶时间')
    await p.getByRole('dialog').getByRole('button', { name: '保存' }).click()
    await p
      .getByRole('dialog')
      .waitFor({ state: 'hidden', timeout: 15000 })
      .catch(() => errors.push('编辑：保存后弹窗没有关上'))
    await check(p, '编辑后', ['下午茶时间'])
    if (await p.getByText('下午茶提醒', { exact: true }).count()) errors.push('编辑后：旧名字还在列表里')

    // 立即执行：真的新建一个对话开始跑，最近一次结果跟着更新
    const fresh = p.locator('li[data-surface]', { hasText: '下午茶时间' })
    await fresh.getByRole('button', { name: '立即执行' }).click()
    await check(p, '立即执行提示', ['已启动对话「下午茶时间」'])
    // 限定在这张卡片里：预置的今日工作带着运行记录，本身就显示「已启动」
    await fresh
      .getByText('已启动', { exact: true })
      .waitFor({ timeout: 5000 })
      .catch(() => errors.push('立即执行后：最近一次结果没有显示「已启动」'))

    // 停用：开关关掉后卡片移到「已停用」组，下次执行显示「不会再次执行」
    await fresh.getByRole('switch', { name: '停用' }).click()
    await groupHeading('已停用')
      .waitFor({ timeout: 5000 })
      .catch(() => errors.push('停用后：没有出现「已停用」分组'))
    if (!(await groupText('已停用')).includes('下午茶时间')) errors.push('停用后：卡片没有归到「已停用」组')
    if (!(await fresh.innerText()).includes('不会再次执行')) errors.push('停用后：没有显示「不会再次执行」')
    if ((await fresh.innerText()).includes('下次执行')) errors.push('停用后：还显示「下次执行」')

    // 删除也收在「计划操作」菜单里：先确认再删，确认前列表里还有
    await fresh.getByRole('button', { name: '计划操作' }).click()
    await p.getByRole('menuitem', { name: '删除' }).click()
    await check(p, '删除确认', ['删除计划「下午茶时间」？', '删除后不会再执行'])
    if (!(await p.getByText('下午茶时间', { exact: true }).count())) errors.push('删除确认：还没确认就把计划删掉了')
    await p.getByRole('dialog').getByRole('button', { name: '删除' }).click()
    await p
      .getByText('下午茶时间', { exact: true })
      .waitFor({ state: 'detached', timeout: 10000 })
      .catch(() => errors.push('删除后：列表里还有这条计划'))
    await check(p, '删除后', ['今日工作'])

    // 别处改了计划（到点启动、另一个标签页改名）：服务端通知「计划变了」，页面不用刷新也不靠定时轮询就跟上。
    // 经真实接口改名（直接导入数据不走这条通知），页面上几秒内换成新名字
    {
      const { input } = await p
        .evaluate(() => fetch('/api/schedules').then((r) => r.json()))
        .then((list) => {
          const one = list.find((x) => x.name === '今日工作')
          const { id, createdAt, updatedAt, ...rest } = one
          return { input: { id, rest } }
        })
      await api.call('PUT', `/schedules/${input.id}`, { ...input.rest, name: '今日工作（别处改的）' })
      await p
        .getByText('今日工作（别处改的）', { exact: true })
        .first()
        .waitFor({ timeout: 5000 })
        .catch(() => errors.push('计划-推送：别处改了计划名，页面 5 秒内没跟上（没收到「计划变了」的通知）'))
      await api.call('PUT', `/schedules/${input.id}`, { ...input.rest, name: '今日工作' })
      await p
        .getByText('今日工作（别处改的）', { exact: true })
        .first()
        .waitFor({ state: 'detached', timeout: 5000 })
        .catch(() => errors.push('计划-推送：计划名改回去后页面没跟上'))
      await check(p, '计划-别处改动跟上', ['今日工作'])
    }

    // 造两条出过问题的计划（错过 / 启动失败）和一条已停用的，验证分组和「最近一次结果」
    await p.evaluate((key) => {
      const db = JSON.parse(localStorage.getItem(key))
      const now = Date.now()
      const day = 86_400_000
      const iso = (ms) => new Date(ms).toISOString()
      const at19 = (ms) => {
        const d = new Date(ms)
        d.setHours(19, 0, 0, 0)
        return d.toISOString()
      }
      const base = {
        prompt: '总结今天做的工作',
        projectId: '',
        agentId: '',
        repeat: 'daily',
        enabled: true,
        status: 'pending',
        lastRunAt: '',
        lastTaskId: '',
        missedAt: '',
        lastError: '',
        runs: [],
        createdAt: iso(now),
        updatedAt: iso(now),
      }
      // 预置的今日工作推到 3 天后：让「每日站会」成为更早的那条，验证概览的「下一次执行」
      // 是从所有还会跑的计划里取最早的，而不是只从「即将执行」组取
      const daily = db.schedules.find((s) => s.name === '今日工作')
      if (daily) daily.at = iso(now + 3 * day)
      db.schedules.push(
        // 错过：下次执行还在（一小时后），最近一次结果是昨天那次没跑；带一条旧错误，
        // 验证「上次启动失败：」前缀后仍能展开。
        // runs 里放两条历史：一次启动成功、一次错过，验证「运行记录」能展开看到
        {
          ...base,
          id: 'ui-missed',
          name: '每日站会',
          at: iso(now + 3_600_000),
          missedAt: at19(now - day),
          lastError: '项目「老项目」已经不存在，到点启动会失败，请重新选择',
          runs: [
            {
              at: at19(now - day),
              happenedAt: iso(now - day + 60_000),
              event: 'miss',
              manual: false,
              taskId: '',
              error: '',
            },
            {
              at: at19(now - 2 * day),
              happenedAt: iso(now - 2 * day + 1_000),
              event: 'run',
              manual: false,
              taskId: '',
              error: '',
            },
          ],
        },
        // 启动失败：单次已经跳过，错误原文比一行长，能展开
        {
          ...base,
          id: 'ui-failed',
          name: '周报提醒',
          repeat: 'once',
          status: 'skipped',
          at: iso(now - day),
          lastError: '项目「老项目」已经不存在：它在项目页里被删掉了，这条计划没法启动对话，重新选一个项目再保存。',
        },
        { ...base, id: 'ui-off', name: '旧提醒', enabled: false, at: iso(now - day) },
      )
      localStorage.setItem(key, JSON.stringify(db))
    }, KEY)
    // 页面上的数据是打开时读的，改完要重载才会重新读
    await p.reload()
    await listView()

    await check(p, '出过问题', ['出过问题', '错过', '面板当时没在跑', '启动失败', '项目「老项目」已经不存在'])
    // 概览的「待执行」是会再自动执行的计划数：出过问题但没停用的也算，允许和「出过问题」重叠
    const overviewText = (await p.getByRole('region', { name: '计划概览' }).innerText()).replace(/\s+/g, ' ')
    if (!overviewText.includes('待执行 2')) errors.push(`计划概览：待执行计数不是 2（${overviewText}）`)
    // 「下一次执行」和计数读同一个集合：出过问题但还会跑的「每日站会」一小时后跑，
    // 比推到 3 天后的今日工作早，必须成为下一次；不能只从「即将执行」组取
    if (!overviewText.includes('每日站会'))
      errors.push(`计划概览：下一次执行不是更早到点的「每日站会」（${overviewText}）`)
    if (overviewText.includes('没有待执行的计划')) errors.push('计划概览：还有会跑的计划时仍写「没有待执行的计划」')
    if ((await groupCount('出过问题')) !== 2)
      errors.push(`出过问题：分组数量不是 2（实际 ${await groupCount('出过问题')}）`)
    if ((await groupCount('已停用')) !== 1) errors.push('已停用：分组数量不是 1（旧提醒应该在停用组）')
    if (!(await groupText('已停用')).includes('旧提醒')) errors.push('已停用：旧提醒没有归到停用组')
    // 限定在计划卡片里：提示条（toast）也是 li，文字里可能带计划名
    const missed = p.locator('li[data-surface]', { hasText: '每日站会' })
    if (!(await missed.innerText()).includes('下次执行')) errors.push('错过的计划：每天的计划还应该显示下次执行')
    // 错过 + 旧错误：渲染文本带「上次启动失败：」前缀，超过 30 字时必须有「展开全文」
    await missed
      .getByRole('button', { name: '展开全文', exact: true })
      .waitFor({ timeout: 5000 })
      .catch(() => errors.push('错过 + 旧错误：前缀加进去后被截断却没有「展开全文」'))
    // 运行记录：默认收起，展开后能看到每次的结果（成功 / 错过各一条）
    await missed.getByRole('button', { name: /运行记录/ }).click()
    const history = missed.locator('ul')
    await history
      .getByText('启动成功', { exact: true })
      .waitFor({ timeout: 5000 })
      .catch(() => errors.push('运行记录：展开后没有「启动成功」这条历史'))
    await history
      .getByText('错过', { exact: true })
      .waitFor({ timeout: 5000 })
      .catch(() => errors.push('运行记录：展开后没有「错过」这条历史'))
    // 错过没有存下来的原因：界面要补一句「面板当时没在跑，不补跑」，否则只剩一个时间
    await history
      .getByText('面板当时没在跑，不补跑')
      .waitFor({ timeout: 3000 })
      .catch(() => errors.push('运行记录：错过的那条没有说明为什么没跑'))
    // 「收起」这类词页面上别处也有（name 默认是子串匹配），限定到这张卡片里并精确匹配
    const failedCard = p.locator('li[data-surface]', { hasText: '周报提醒' })
    await failedCard
      .getByRole('button', { name: '展开全文', exact: true })
      .click({ timeout: 5000 })
      .catch(() => errors.push('启动失败：长错误没有「展开全文」'))
    await failedCard
      .getByRole('button', { name: '收起', exact: true })
      .waitFor({ timeout: 3000 })
      .catch(() => errors.push('启动失败：展开后没有「收起」'))

    // 「立即执行」不改排期，只记下这次启动并清掉上次错误
    await failedCard.getByRole('button', { name: '立即执行' }).click()
    await failedCard
      .getByText('已启动', { exact: true })
      .waitFor({ timeout: 5000 })
      .catch(() => errors.push('立即执行后：单次计划没有变成「已启动」'))
    if (!(await failedCard.innerText()).includes('不会再次执行'))
      errors.push('立即执行后：单次计划没有归到「不会再执行」')
    if ((await groupCount('出过问题')) !== 1) errors.push('立即执行后：失败的卡片没有离开「出过问题」组')

    // 窄窗口：卡片和操作按钮都放得下，不出现横向滚动（check 里会断言）
    for (const width of [375, 1024]) {
      await p.setViewportSize({ width, height: 820 })
      await p.reload()
      await listView()
      await check(p, `计划-${width} 宽度`, ['出过问题', '错过', '新建计划'])
    }

    // 空状态：清掉计划后给出「到点 → 新建对话 → 在项目里执行」三步和两个入口
    await p.setViewportSize({ width: 1440, height: 900 })
    await p.evaluate((key) => {
      const db = JSON.parse(localStorage.getItem(key))
      db.schedules = []
      localStorage.setItem(key, JSON.stringify(db))
    }, KEY)
    await p.reload()
    await check(p, '计划空状态', ['还没有计划', '到点', '新建对话', '在项目里执行', '新建今日工作', '新建空白计划'])
    // 空白计划：名称不预填模板，用户自己写
    await p.getByRole('button', { name: '新建空白计划' }).click()
    const blankDlg = p.getByRole('dialog')
    const blankName = await blankDlg.getByLabel('名称').inputValue()
    if (blankName !== '') errors.push(`新建空白计划：名称不是空的（${blankName}）`)
    await blankDlg.getByRole('button', { name: '取消' }).click()
  }

  // ---- 工作总结 ----
  // 左边是按日期归档的报告树，右边是提炼面板：来源（报告 / 对话）→ 按天 / 按周 → 项目 → 提炼（默认全选）→ 合并 / 拆开 / 编辑 → 保存报告
  {
    const p = await page({ width: 1440, height: 900 })
    await p.goto(base + '#/summary')

    await p
      .getByRole('button', { name: '工作总结' })
      .first()
      .waitFor({ timeout: 5000 })
      .catch(() => errors.push('工作总结：左侧导航里没有入口'))
    await check(p, '工作总结-提炼面板', ['工作总结', '提炼工作总结', '来源', '日期', '项目'])

    // 报告树：预置数据里有几份报告，按日期分组（同一天两份在一个组里），周报在「第 n 周」组里
    const tree = p.getByRole('region', { name: '工作总结列表' })
    await tree
      .getByRole('group')
      .first()
      .waitFor({ timeout: 5000 })
      .catch(() => errors.push('工作总结：左侧没有按日期分组的报告树'))
    if (!(await tree.getByRole('group', { name: /^昨天 · / }).count()))
      errors.push('工作总结：报告树里没有「昨天」这一组')
    else if (
      (await tree
        .getByRole('group', { name: /^昨天 · / })
        .getByRole('button')
        .count()) < 3
    )
      errors.push('工作总结：同一天的两份报告没有挂在同一个日期下')
    if (!(await tree.getByRole('group', { name: /^第 \d+ 周/ }).count()))
      errors.push('工作总结：报告树里没有按周的分组')
    await check(p, '工作总结-报告树')

    // 来源在最上面，默认是「对话」；粒度和 Token 用量一样有按天 / 按周和月历
    const source = p.getByRole('radiogroup', { name: '报告来源' })
    if ((await source.getByRole('radio', { name: '对话' }).getAttribute('aria-checked')) !== 'true')
      errors.push('工作总结：默认来源不是「对话」')
    const grain = p.getByRole('radiogroup', { name: '报告粒度' })
    await grain.getByRole('radio', { name: '按周' }).click()
    await p
      .getByRole('button', { name: /选择时间范围（第 \d+ 周/ })
      .waitFor({ timeout: 3000 })
      .catch(() => errors.push('工作总结：切到按周后时间按钮没有显示「第 n 周」'))
    await grain.getByRole('radio', { name: '按天' }).click()

    // 加项目：弹层里点一个就加进来，加过的项目留在面板上（不用再挑对话）
    const add = p.getByRole('button', { name: '添加项目' })
    for (let i = 0; i < 2; i++) {
      await add.click()
      await p.locator('[data-radix-popper-content-wrapper] button').first().click()
    }
    if ((await p.locator('[data-summary-project]').count()) !== 2) errors.push('工作总结：添加两个项目后面板上不是两个')
    await check(p, '工作总结-添加项目')
    // 切走再回来：加过的项目还在
    await p.getByRole('button', { name: '计划', exact: true }).first().click()
    await p.getByRole('button', { name: '工作总结', exact: true }).first().click()
    await p
      .locator('[data-summary-project]')
      .nth(1)
      .waitFor({ timeout: 5000 })
      .catch(() => errors.push('工作总结：切页面回来后加过的项目没了'))

    // 提炼：出来的是一条条条目，需求和问题分组，提炼完默认全选（ADR 0101），右边实时预览
    await p.getByRole('button', { name: '开始提炼' }).click()
    const needs = p.getByRole('region', { name: '需求', exact: true })
    const bugs = p.getByRole('region', { name: '问题', exact: true })
    await p
      .locator('[data-summary-confirm]')
      .getByText(/将写入 需求 \d+ · 问题 \d+/)
      .waitFor({ timeout: 15000 })
      .catch(() => errors.push('工作总结：提炼完没有默认全选（确认栏不是「将写入 需求 n · 问题 m」）'))
    for (const [g, r] of [
      ['需求', needs],
      ['问题', bugs],
    ])
      if (!(await r.count())) errors.push(`工作总结：条目里没有「${g}」这一组`)
    const preview = p.locator('[data-summary-preview]')
    if (!(await preview.count())) errors.push('工作总结：宽屏提炼页右边没有实时预览')
    // 需求也带关键代码、有整体思路（ADR 0101）
    if (!(await needs.locator('[data-summary-code]').count())) errors.push('工作总结：需求卡上没有关键代码')
    if (!(await needs.locator('[data-summary-approach]').count())) errors.push('工作总结：需求卡上没有整体思路')
    if (!(await bugs.locator('[data-summary-code]').count())) errors.push('工作总结：修好的问题卡上没有关键代码')
    await check(p, '工作总结-分项')

    const titleOf = (card) => card.locator('p').first().textContent()
    const needCards = needs.locator('[data-summary-entry]')
    const needCount = await needCards.count()
    // 取消勾选一条（挑标题只出现一次的，两个项目可能有同名的事）：预览里没有它，生成的报告里也没有
    const titles = await needCards.evaluateAll((cards) => cards.map((c) => c.querySelector('p')?.textContent ?? ''))
    const skipAt = titles.findIndex((x, i) => i >= 2 && titles.indexOf(x) === titles.lastIndexOf(x))
    const skipped = skipAt >= 0 ? titles[skipAt] : ''
    if (skipped) {
      await needCards
        .nth(skipAt)
        .getByRole('checkbox', { name: /^不写进报告：/ })
        .click()
      await p.waitForTimeout(200)
      if (await preview.getByText(skipped, { exact: false }).count()) errors.push('工作总结：取消勾选的条目还在预览里')
    }
    // 手动合并：第二条合并到第一条，条数少一条、出现「合并 2 条」；拆开还原
    if (needCount > 1) {
      const target = await titleOf(needCards.first())
      await needCards.nth(1).hover()
      await needCards.nth(1).getByRole('button', { name: '合并到…' }).click()
      await p.getByRole('menuitem', { name: target, exact: true }).click()
      if ((await needCards.count()) !== needCount - 1) errors.push('工作总结：合并后条数没少一条')
      const merged = needCards.first().locator('[data-summary-merged]')
      if (!(await merged.count())) errors.push('工作总结：合并后的卡片没有标「合并 n 条」')
      await check(p, '工作总结-合并')
      await needCards.first().hover()
      await needCards
        .first()
        .getByRole('button', { name: /^拆开/ })
        .click()
        .catch(() => errors.push('工作总结：合并过的卡片上没有「拆开」'))
      if ((await needCards.count()) !== needCount) errors.push('工作总结：拆开后没有还原成原来的条数')
    }
    // 就地改标题：卡片和预览都跟着变
    await needCards.first().hover()
    await needCards.first().getByRole('button', { name: '编辑', exact: true }).click()
    await needCards.first().locator('[data-summary-editor] input').fill('改过的需求标题')
    await needCards.first().getByRole('button', { name: '保存', exact: true }).click()
    const needTitle = '改过的需求标题'
    if (!(await needCards.first().getByText(needTitle).count())) errors.push('工作总结：改过的标题没有显示在卡片上')
    // 预览是保存后重新拼的，慢机器上晚一拍：等它出现，不是点完马上数（8261774 的 CI 两次都卡在这，截图里预览其实已经变了）
    await preview
      .getByText(needTitle, { exact: false })
      .first()
      .waitFor({ timeout: 5000 })
      .catch(() => errors.push('工作总结：改过的标题没有进实时预览'))
    // 待确认时给问题附一个单子（ADR 0043）：填完显示在条目下，生成后写进报告
    const bugCard = bugs.locator('[data-summary-entry]').first()
    await bugCard.getByRole('button', { name: '附加单子' }).click()
    await bugCard.getByLabel('单子链接').fill('BUG-123')
    await bugCard.getByLabel('单子链接').press('Enter')
    await bugCard
      .locator('[data-summary-link]')
      .getByText('BUG-123')
      .waitFor({ timeout: 3000 })
      .catch(() => errors.push('工作总结：附加的单子没有显示在条目下'))
    await check(p, '工作总结-采纳')
    // 切到别的页面再回来，改过的条目还在（存在本机页面状态里，所以只切页面、不整页刷新）
    await p.evaluate(() => (location.hash = '#/overview'))
    await p.waitForTimeout(300)
    await p.evaluate(() => (location.hash = '#/summary'))
    await needs
      .getByText(needTitle)
      .first()
      .waitFor({ timeout: 8000 })
      .catch(() => errors.push('工作总结：切页面回来后改过的条目没了'))
    await p.getByRole('button', { name: '保存报告' }).click()
    const view = p.getByRole('main', { name: '报告' })
    await view.waitFor({ timeout: 8000 }).catch(() => errors.push('工作总结：保存后没有打开生成的报告'))
    // 报告页默认卡片：全部 / 需求 / 问题页签，需求卡带思路和代码
    const cards = view.locator('[data-summary-cards] [data-summary-entry]')
    await cards
      .first()
      .waitFor({ timeout: 5000 })
      .catch(() => errors.push('工作总结：报告页没有按条目画成卡片'))
    if (!(await view.getByText(needTitle, { exact: false }).count())) errors.push('工作总结：改过的需求没有写进报告')
    if (skipped && (await view.getByText(skipped, { exact: true }).count()))
      errors.push('工作总结：没勾的条目也写进了报告')
    if (!(await tree.getByRole('group', { name: /^今天 · / }).count()))
      errors.push('工作总结：新报告没有出现在「今天」这一组')
    await check(p, '工作总结-报告')
    const all = await cards.count()
    await view.getByRole('radio', { name: /^问题 \d+$/ }).click()
    if ((await cards.count()) >= all || (await view.locator('[data-summary-cards] [data-kind="need"]').count()))
      errors.push('工作总结：「问题」页签里还有需求卡')
    if (!/复制问题/.test((await view.locator('[data-summary-copy]').textContent()) ?? ''))
      errors.push('工作总结：切到「问题」页签后复制按钮没跟着变成「复制问题」')
    await check(p, '工作总结-问题页签')
    await view.getByRole('radio', { name: /^全部 \d+$/ }).click()
    // 宽屏整页不滚，只有报告区自己滚：滚动区里的绝对定位元素（sr-only）逃出来会把文档撑高，
    // 拖选到报告底部时浏览器接着滚整页，顶栏和标题被推出视口
    const docOver = await p.evaluate(() => document.documentElement.scrollHeight - innerHeight)
    if (docOver > 1) errors.push(`工作总结：报告页把整页撑高了 ${docOver}px，拖选到底部时整页会跟着滚`)

    // 复制菜单：可以只复制一类、关掉代码；复制后弹成功提示
    await view.locator('[data-summary-copy-menu]').click()
    await check(p, '工作总结-复制菜单', [
      '复制全部（纯文本）',
      '只复制需求',
      '只复制问题',
      '复制 Markdown',
      '带关键代码',
    ])
    await p.getByRole('menuitem', { name: '只复制问题' }).click()
    await p
      .getByText('已复制报告')
      .first()
      .waitFor({ timeout: 3000 })
      .catch(() => errors.push('工作总结：复制后没有成功提示'))

    // 编辑原文（更多菜单）：Markdown 正文（ADR 0065 + 0101）：开头一句概要，节标题紧跟条目，
    // 条目下缩进写「- 原因：」，关键代码跟在条目里，空的明天计划不写，没有连续空行
    await view.locator('[data-summary-more]').click()
    await p.getByRole('menuitem', { name: '编辑原文' }).click()
    const text = await view
      .getByLabel('报告正文')
      .inputValue()
      .catch(() => '')
    if (!/^# \d+月\d+日工作日报\n\n今天/.test(text))
      errors.push(`工作总结：报告开头不是日报标题加概要（${text.slice(0, 30)}）`)
    if (!/^## 需求\n1\. /m.test(text)) errors.push('工作总结：需求节标题后不是紧跟「1. 标题」')
    if (!/^ {3}- 原因：/m.test(text)) errors.push('工作总结：问题条目下没有「- 原因：」')
    if (!/^ {3}- 思路：/m.test(text)) errors.push('工作总结：需求条目下没有「- 思路：」')
    if (!/^ {3}- 关键代码：`[^`]+`\n {5}```/m.test(text)) errors.push('工作总结：关键代码没有跟在条目里')
    if (/附：关键代码/.test(text)) errors.push('工作总结：默认设置下关键代码还在附录里')
    if (/^###|\*\*原因\*\*/m.test(text)) errors.push('工作总结：报告里还有三级标题或加粗小标题（旧模板）')
    if (/\n\n\n/.test(text)) errors.push('工作总结：报告里有连续空行')
    if (!/（已修复 · BUG-123）|（未解决 · BUG-123）/.test(text)) errors.push('工作总结：待确认时附的单子没有写进报告')
    if (/^## 明天计划$/m.test(text)) errors.push('工作总结：空的「明天计划」默认不该写')
    // 拖选往下拉：输入框只能跟着往下滚。全站的「光标滚进视野」兜底量的是选区起点，
    // 拖选时也跟着滚的话会和浏览器的自动滚动来回抢，输入框抽搐、选不下去。压矮输入框让它有滚动条，不改正文
    const body = view.getByLabel('报告正文')
    await body.evaluate((el) => {
      el.style.minHeight = '0'
      el.style.height = '120px'
      el.scrollTop = 0
    })
    const tb = await body.boundingBox()
    await p.evaluate(() => {
      const el = document.querySelector('textarea[aria-label="报告正文"]')
      window.__dragTops = []
      const tick = () => {
        if (!window.__dragTops) return
        window.__dragTops.push(el.scrollTop)
        requestAnimationFrame(tick)
      }
      tick()
    })
    await p.mouse.move(tb.x + 60, tb.y + 20)
    await p.mouse.down()
    await p.mouse.move(tb.x + 60, tb.y + tb.height - 6, { steps: 8 })
    await p.waitForTimeout(800)
    await p.mouse.up()
    const tops = await p.evaluate(() => {
      const r = window.__dragTops
      window.__dragTops = null
      return r
    })
    if (tops.some((v, i) => i > 0 && v < tops[i - 1] - 1))
      errors.push('工作总结：在编辑框里往下拖选时输入框来回抽搐（滚动位置往回跳）')
    else if (Math.max(...tops) < 1) errors.push('工作总结：在编辑框里往下拖选到底边时输入框没有跟着滚')
    await body.evaluate((el) => el.removeAttribute('style'))
    await view.getByRole('button', { name: '看卡片' }).click()

    // 再次生成（更多菜单）：条目连同单子和改过的标题回到待确认，保存后是一份新报告，原报告还在
    const firstId = await p.evaluate(() => location.hash)
    await view.locator('[data-summary-more]').click()
    await p.getByRole('menuitem', { name: '再次生成' }).click()
    await p
      .locator('[data-summary-confirm]')
      .getByText(/将写入 需求 \d+ · 问题 \d+/)
      .waitFor({ timeout: 5000 })
      .catch(() => errors.push('工作总结：再次生成后条目没有回到待确认（应全部预先勾上）'))
    if (!(await p.locator('[data-summary-link]').getByText('BUG-123').count()))
      errors.push('工作总结：再次生成时单子没有带回来')
    if (!(await needs.getByText(needTitle).count())) errors.push('工作总结：再次生成时改过的标题没有带回来')
    await p.getByRole('button', { name: '保存报告' }).click()
    await p
      .locator('[data-summary-based-on]')
      .waitFor({ timeout: 8000 })
      .catch(() => errors.push('工作总结：再次生成的报告没写是从哪份生成的'))
    if ((await p.evaluate(() => location.hash)) === firstId)
      errors.push('工作总结：再次生成覆盖了原报告，应该是新的一份')
    // 原报告还在：跳回它的地址能打开，不会被当成「已经不在本机」退回提炼面板
    await p.evaluate((h) => (location.hash = h), firstId)
    await p.waitForTimeout(400)
    if ((await p.evaluate(() => location.hash)) !== firstId || (await p.locator('[data-summary-based-on]').count()))
      errors.push('工作总结：再次生成后原报告打不开了')
    await check(p, '工作总结-再次生成')

    // 报告来源 + 按周：列出这一周可以汇总的报告
    await p.getByRole('button', { name: '新建' }).first().click()
    await source.getByRole('radio', { name: '报告' }).click()
    await grain.getByRole('radio', { name: '按周' }).click()
    await p
      .getByRole('list', { name: '要汇总的报告' })
      .waitFor({ timeout: 3000 })
      .catch(() => errors.push('工作总结：报告来源按周时没有列出这一周的报告'))
    await check(p, '工作总结-报告来源')

    // 删除：确认后从树里消失，回到提炼面板
    const before = await tree
      .getByRole('button')
      .filter({ hasText: /需求 \d+ · 问题 \d+/ })
      .count()
    await tree
      .getByRole('group', { name: /^今天 · / })
      .getByRole('button')
      .nth(1)
      .click()
    await p.locator('[data-summary-more]').click()
    await p.getByRole('menuitem', { name: '删除这份报告' }).click()
    await p.getByRole('dialog').getByRole('button', { name: '删除' }).click()
    await p
      .getByRole('heading', { name: '提炼工作总结' })
      .waitFor({ timeout: 5000 })
      .catch(() => errors.push('工作总结：删除后没有回到提炼面板'))
    const after = await tree
      .getByRole('button')
      .filter({ hasText: /需求 \d+ · 问题 \d+/ })
      .count()
    if (after !== before - 1) errors.push(`工作总结：删除后报告数没少一份（${before} → ${after}）`)

    // 手机宽度：树、设置和分项都要能正常换行
    await p.setViewportSize({ width: 480, height: 900 })
    await settle(p).catch(() => {})
    await check(p, '工作总结-手机宽度')
  }
  // ---- 对话总览 ----
  // 所有项目的顶层对话按「要不要你管」分组；勾选后出现批量停止 / 归档，手机宽度不横向滚动
  {
    const p = await page({ width: 1440, height: 900 })
    await p.goto(base + '#/overview')
    await p
      .locator('[data-overview-row]')
      .first()
      .waitFor({ timeout: 8000 })
      .catch(() => errors.push('对话总览：没有列出对话'))
    await check(p, '对话总览', ['对话总览', '等你处理', '执行中'])
    // 行上右键：和侧栏任务行同一份菜单，前面多「打开」「选择」
    await p.locator('[data-overview-row]').first().click({ button: 'right' })
    await p
      .getByRole('menu')
      .waitFor({ timeout: 3000 })
      .catch(() => errors.push('对话总览：行上右键没有出现菜单'))
    await check(p, '对话总览-右键菜单', ['打开', '选择', '重命名', '归档', '删除'])
    await p.keyboard.press('Escape')
    await p.locator('[data-overview-row]').first().getByRole('checkbox').click()
    await p
      .locator('[data-overview-batch]')
      .waitFor({ timeout: 3000 })
      .catch(() => errors.push('对话总览：勾选后没有出现批量操作'))
    await check(p, '对话总览-已选', ['已选 1 个', '停止', '归档'])
    await p.setViewportSize({ width: 480, height: 900 })
    await settle(p).catch(() => {})
    await check(p, '对话总览-手机宽度')
  }
  // ---- 我不在（分析稿 A4）----
  // 总览顶上的开关；演示放了一条自动选过的记录：点「去改」回到那个对话，输入框里先填好一句；开着时首页有提示
  {
    const p = await page({ width: 1440, height: 900 })
    await p.goto(base + '#/overview')
    const card = p.locator('[data-away]')
    await p
      .locator('[data-away-pick]')
      .first()
      .waitFor({ timeout: 8000 })
      .catch(() => errors.push('我不在：总览上没有列出自动选过的'))
    await check(p, '我不在-关着', ['我不在', '自动选过的 1 项', '去改', '新加的配置项放在哪个文件？'])
    await card.getByRole('switch').click()
    await p
      .locator('[data-away-since]')
      .waitFor({ timeout: 5000 })
      .catch(() => errors.push('我不在：打开后没有写从几点开着'))
    await check(p, '我不在-开着', ['起开着'])
    await p.goto(base + '#/')
    await check(p, '首页-我不在开着', ['「我不在」开着 · 替你选了 1 项'])
    await p.goto(base + '#/overview')
    await p.locator('[data-away-pick]').first().getByRole('button', { name: '去改' }).click()
    await p
      .waitForURL(/#\/projects\/.+/, { timeout: 5000 })
      .catch(() => errors.push('我不在：点「去改」没有回到那个对话'))
    await p
      .locator('#task-prompt, [contenteditable]')
      .filter({ hasText: '面板替我选了' })
      .first()
      .waitFor({ timeout: 8000 })
      .catch(() => errors.push('我不在：回到对话后输入框里没有先填好「我改成」'))
    await check(p, '我不在-去改', ['我改成'])
    await p.goto(base + '#/overview')
    await p.setViewportSize({ width: 390, height: 844 })
    await check(p, '我不在-手机宽度', ['我不在'])
    await p.locator('[data-away-pick]').first().getByRole('button', { name: '知道了' }).click()
    await p
      .locator('[data-away-picks]')
      .waitFor({ state: 'detached', timeout: 5000 })
      .catch(() => errors.push('我不在：点「知道了」后记录没去掉'))
  }
  // ---- 对话总览 · Bug 视图 ----
  // 所有用户报的 Bug（子对话）一页看：顶上是流程数据，下面按「等你处理 / 进行中 / 已结束」分组，
  // 每行画五步进度和现在等谁；点一行打开父对话并在右栏切到那个子对话；手机宽度不横向滚动
  {
    const p = await page({ width: 1440, height: 900 })
    await p.goto(base + '#/overview')
    await p
      .locator('[data-overview-row]')
      .first()
      .waitFor({ timeout: 8000 })
      .catch(() => errors.push('Bug 视图：对话总览没有列出对话'))
    // 演示数据里没有 Bug：没有时切过去是空态，不是空白
    await p.locator('[data-seg-id="bugs"]').click()
    await check(p, 'Bug 视图-空态', ['还没有用户报的 Bug', 'Bug 总数'])

    // 造七个走到不同地方的 Bug（演示数据种子写完之后、下一次加载之前改，见 patchDemoOnce）
    await patchDemoOnce(p, 'bug-overview', (db) => {
      const parent = db.tasks.find((x) => x.title.includes('购物车右上角'))
      const seed = db.tasks.find((x) => x.parentTaskId === parent.id && x.title.includes('修侧栏时间显示'))
      const ago = (min) => new Date(Date.now() - min * 60000).toISOString()
      let seq = 0
      const d = (phase, status, min, more = {}) => ({
        version: ++seq,
        rev: 1,
        phase,
        confirmed: phase !== 'evidence',
        level: 'standard',
        at: ago(min),
        status,
        decidedAt: status === 'pending' || status === 'superseded' ? undefined : ago(min - 2),
        notes: [],
        answers: [],
        files: [],
        logPlan: [],
        ...more,
      })
      const add = (id, title, diagnoses, more = {}) =>
        db.tasks.push({
          ...JSON.parse(JSON.stringify(seed)),
          id: `bug-${id}`,
          title,
          bug: { kind: 'report', diagnoses },
          status: 'done',
          working: false,
          resolved: false,
          requests: [],
          createdAt: ago(60 * 30),
          ...more,
        })
      add('confirm', '购物车角标删完最后一件还显示 1', [
        d('evidence', 'answered', 300, { awaiting: { at: ago(290), added: [] } }),
        d('cause', 'approved', 200, { rating: { tier: 'low', percent: 90, why: '' } }),
        d('plan', 'pending', 135, { rating: { tier: 'low', percent: 90, why: '' } }),
      ])
      add('repro', '导出订单 CSV 中文乱码', [
        d('evidence', 'answered', 400, { awaiting: { at: ago(390), added: [] } }),
        d('evidence', 'pending', 50, { decidedAt: ago(48), awaiting: { at: ago(42), added: [] } }),
      ])
      add('verify', '结算页优惠券叠加后金额算错', [
        d('cause', 'superseded', 900, { decidedAt: ago(880), level: 'deep' }),
        d('evidence', 'answered', 800, { level: 'deep' }),
        d('cause', 'approved', 700, { level: 'deep' }),
        d('plan', 'approved', 600, { level: 'deep' }),
        d('fix', 'approved', 500, { level: 'deep' }),
        d('verify', 'pending', 60 * 26, { level: 'deep', rating: { tier: 'high', percent: 75, why: '' } }),
      ])
      add('idle', '列表滚动到底不加载下一页', [
        d('cause', 'approved', 20, { rating: { tier: 'mid', percent: 80, why: '' } }),
      ])
      add('fixed', '登录后头像偶尔不刷新', [
        d('plan', 'approved', 1000, { level: 'quick', rating: { tier: 'mid', percent: 85, why: '' } }),
        d('fix', 'approved', 900, { level: 'quick' }),
        d('verify', 'approved', 800, { level: 'quick' }),
      ])
      add('fixed2', '侧栏折叠后图标错位', [
        d('cause', 'approved', 3000, { rating: { tier: 'low', percent: 95, why: '' } }),
        d('plan', 'approved', 2900),
        d('fix', 'approved', 2800),
        d('verify', 'answered', 2700),
        d('plan', 'approved', 2600),
        d('fix', 'approved', 2500),
        d('verify', 'approved', 2400),
      ])
      add('cancelled', '设置页保存按钮要点两次才生效', [d('cause', 'cancelled', 60 * 50)])
      // 流程视图要的数：一个被推了 3 次、交代过一次卡住，一个被评审退回 2 次
      const verify = db.tasks.find((x) => x.id === 'bug-verify')
      verify.driveCount = { key: '', n: 0, input: '', total: 3 }
      verify.turnEnds = [
        { at: ago(70), outcome: 'blocked', need: '等用户' },
        { at: ago(65), outcome: 'done' },
      ]
      const idle = db.tasks.find((x) => x.id === 'bug-idle')
      idle.steps = [{ ...(idle.steps?.[0] ?? {}), id: 'review-s', title: '实现', kind: 'agent', reviews: 2 }]
    })
    await p.reload()
    await p
      .locator('[data-overview-row]')
      .first()
      .waitFor({ timeout: 8000 })
      .catch(() => {})
    // 页头「Bug」上有提示点：不切过去也知道有 Bug 在等你
    await p
      .locator('[data-seg-id="bugs"] [aria-label="3 个 Bug 等你处理"]')
      .waitFor({ timeout: 8000 })
      .catch(() => errors.push('Bug 视图：页头「Bug」上没有「3 个 Bug 等你处理」的提示点'))
    await p.locator('[data-seg-id="bugs"]').click()
    await p
      .locator('[data-bug-row]')
      .first()
      .waitFor({ timeout: 8000 })
      .catch(() => errors.push('Bug 视图：没有列出 Bug'))
    await check(p, 'Bug 视图', [
      'Bug 总数',
      '一次修好',
      '平均确认次数',
      '平均论证轮数',
      '根因等级',
      '各步平均停留',
      '等你处理',
      '进行中',
      '已结束',
      '等你确认',
      '等你复现',
      '等你验证',
      '没在执行',
      '已修好',
      '已取消',
      '论证 · 第 2 轮',
    ])
    const view = await p.evaluate(() => ({
      groups: [...document.querySelectorAll('[data-bug-group]')].map(
        (g) => `${g.dataset.bugGroup}:${g.querySelectorAll('[data-bug-row]').length}`,
      ),
      who: [...document.querySelectorAll('[data-bug-row]')].map((r) => `${r.dataset.bugRow}=${r.dataset.bugWho}`),
      stat: Object.fromEntries(
        [...document.querySelectorAll('[data-bug-stat]')].map((c) => [
          c.dataset.bugStat,
          c.querySelector('.text-xl')?.textContent ?? c.textContent,
        ]),
      ),
      // 等你确认方案的那一行：论证、根因打勾，修复方案高亮，后两步还没到
      steps: [...document.querySelectorAll('[data-bug-row="bug-confirm"] [data-bug-steps]')]
        .filter((el) => el.getClientRects().length)
        .map((el) => [...el.querySelectorAll('[data-step]')].map((x) => x.dataset.step).join(',')),
      checks: [...document.querySelectorAll('[data-bug-row="bug-confirm"] [data-bug-steps]')]
        .filter((el) => el.getClientRects().length)
        .map((el) => el.querySelectorAll('svg').length),
    }))
    if (view.groups.join(' ') !== 'you:3 active:1 ended:3')
      errors.push(`Bug 视图：分组不是「等你 3 / 进行中 1 / 已结束 3」（${view.groups.join(' ')}）`)
    // 等你处理的在最上面、等得最久的在前；已结束的最近结束的在前
    const order = [
      'bug-verify=verify',
      'bug-confirm=confirm',
      'bug-repro=repro',
      'bug-idle=idle',
      'bug-fixed=fixed',
      'bug-fixed2=fixed',
      'bug-cancelled=cancelled',
    ]
    if (view.who.join(' ') !== order.join(' ')) errors.push(`Bug 视图：行的顺序或状态不对（${view.who.join(' ')}）`)
    if (view.steps.join('|') !== 'done,done,current,todo,todo' || view.checks.join() !== '2')
      errors.push(`Bug 视图：五步进度不是两个打勾、第三步高亮（${view.steps.join('|')}，勾 ${view.checks.join()} 个）`)
    // 七个 Bug；修好的两个里一个验证没过重出了方案，一次修好是 50%
    if (view.stat.total !== '7' || view.stat['first-try'] !== '50%')
      errors.push(`Bug 视图：汇总不是「总数 7、一次修好 50%」（${JSON.stringify(view.stat)}）`)
    if (!/低级\s*2.*中级\s*2.*高级\s*1/.test(view.stat.tiers ?? ''))
      errors.push(`Bug 视图：根因等级分布不是低级 2、中级 2、高级 1（${view.stat.tiers}）`)

    // 搜索框对 Bug 视图也管用
    await p.getByLabel('搜标题或项目').fill('优惠券')
    await settle(p).catch(() => {})
    const hits = await p.locator('[data-bug-row]').count()
    if (hits !== 1) errors.push(`Bug 视图：搜「优惠券」应只剩 1 行（实际 ${hits}）`)
    await p.getByLabel('搜标题或项目').fill('')

    // Bug 有变化服务端会通知，列表不靠定时轮询也跟上：经真实接口给一个 Bug 子对话改名，几秒内行里换成新标题
    await api.call('PATCH', '/tasks/bug-idle', { title: '列表滚动到底不加载下一页（改过名）' })
    await p
      .locator('[data-bug-row]', { hasText: '改过名' })
      .waitFor({ timeout: 6000 })
      .catch(() => errors.push('Bug 视图-推送：Bug 子对话改名后列表 6 秒内没跟上（没收到「Bug 变了」的通知）'))
    await api.call('PATCH', '/tasks/bug-idle', { title: '列表滚动到底不加载下一页' })
    await p
      .locator('[data-bug-row]', { hasText: '改过名' })
      .waitFor({ state: 'detached', timeout: 6000 })
      .catch(() => errors.push('Bug 视图-推送：Bug 子对话名字改回去后列表没跟上'))

    await p.setViewportSize({ width: 375, height: 800 })
    await settle(p).catch(() => {})
    await check(p, 'Bug 视图-手机宽度', ['等你验证', '修复方案'])
    // 手机宽度下五步进度挪到标题下面，仍然看得见，行不超出卡片
    const narrow = await p.evaluate(() => {
      const row = document.querySelector('[data-bug-row="bug-confirm"]')
      const steps = [...row.querySelectorAll('[data-bug-steps]')].filter((el) => el.getClientRects().length)
      return { steps: steps.length, right: row.getBoundingClientRect().right, width: window.innerWidth }
    })
    if (narrow.steps !== 1) errors.push(`Bug 视图-手机宽度：五步进度应只显示一份（实际 ${narrow.steps}）`)
    if (narrow.right > narrow.width) errors.push('Bug 视图-手机宽度：行超出了屏幕')

    // 点一行：打开它的父对话，右栏切到这个子对话
    await p.setViewportSize({ width: 1440, height: 900 })
    await p.locator('[data-bug-row="bug-confirm"] button').click()
    await p
      .locator('[role="tab"]')
      .filter({ hasText: '购物车角标删完最后一件还显示 1' })
      .first()
      .waitFor({ state: 'attached', timeout: 8000 })
      .catch(() => errors.push('Bug 视图：点一行没有在父对话的右栏打开那个子对话'))
    if (!p.url().includes('#/projects/')) errors.push(`Bug 视图：点一行没有跳到项目对话（${p.url()}）`)

    // 流程视图（扩展 4）：项目里所有对话的推进、退回、合回、等你，按角色分开，再列返工多的对话
    await p.goto(base + '#/overview')
    await p.locator('[data-seg-id="flow"]').click()
    await p
      .locator('[data-flow-stats]')
      .waitFor({ timeout: 8000 })
      .catch(() => errors.push('流程视图：没有画出顶上的数字'))
    await check(p, '流程视图', ['平均推进次数', '评审退回', '一次合回', '平均等你', '按角色', '推得多、返工多的对话'])
    const flow = await p.evaluate(() => ({
      total: document.querySelector('[data-flow-stat="total"]')?.textContent ?? '',
      rejects: document.querySelector('[data-flow-stat="rejects"]')?.textContent ?? '',
      roles: document.querySelectorAll('[data-flow-role]').length,
      hot: [...document.querySelectorAll('[data-flow-row]')].map((el) => el.getAttribute('data-flow-row')),
    }))
    if (!/\d/.test(flow.total) || /对话0/.test(flow.total)) errors.push(`流程视图：对话数不对（${flow.total}）`)
    // 演示数据里本来就有被退回过的对话，种子又加了 2 次：至少 2
    if (!(Number(/评审退回(\d+)/.exec(flow.rejects)?.[1]) >= 2))
      errors.push(`流程视图：评审退回少于 2（${flow.rejects}）`)
    if (!flow.roles) errors.push('流程视图：按角色一行都没有')
    // 退回过的排在只是被推过的前面
    const [idleAt, verifyAt] = [flow.hot.indexOf('bug-idle'), flow.hot.indexOf('bug-verify')]
    if (idleAt < 0 || verifyAt < 0 || idleAt > verifyAt)
      errors.push(`流程视图：返工多的对话应先列退回过的、再列被推过的（${flow.hot.join(' ')}）`)
    await p.setViewportSize({ width: 375, height: 800 })
    await settle(p).catch(() => {})
    await check(p, '流程视图-手机宽度', ['平均推进次数', '按角色'])
    await p.setViewportSize({ width: 1440, height: 900 })
  }
  // ---- 轮次导航 ----
  // 对话右上角每轮一根横杠：悬停弹出那一轮的要求和回复开头，点横杠跳过去并高亮那一根
  {
    // 上一块（Bug 视图）在这个对话下面加了等确认的 Bug 子对话：诊断报告会自己弹出来挡住输入框。
    // 各块共用一个服务端，这里把它们拿掉
    await patchData(api, (db) => {
      db.tasks = db.tasks.filter((t) => !String(t.id).startsWith('bug-'))
    })
    const p = await openCartTask({ base, page, errors })
    for (const text of ['把按钮颜色改成主题色', '再检查一下窄屏下会不会挤到标题']) {
      await p.locator('#follow-up').click()
      await p.keyboard.type(text)
      await p.keyboard.press('Enter')
      await p
        .locator('[data-user]')
        .filter({ hasText: text })
        .waitFor({ timeout: 8000 })
        .catch(() => {})
    }
    const dashes = p.locator('[data-turn-rail] nav button')
    await dashes
      .nth(2)
      .waitFor({ timeout: 8000 })
      .catch(() => errors.push('轮次导航：三轮对话没有出现三根横杠'))
    if ((await dashes.count()) >= 3) {
      await dashes.nth(1).hover()
      const card = p.locator('[data-turn-rail] [role=tooltip]')
      await card.waitFor({ timeout: 3000 }).catch(() => errors.push('轮次导航：悬停横杠没有弹出预览'))
      await check(p, '轮次导航-悬停预览', ['第 2 轮', '把按钮颜色改成主题色'])
      // 卡片整张在视口里：贴着顶端的横杠也不能把卡片顶出页签栏
      const box = await card.boundingBox()
      if (box && box.y < 0) errors.push(`轮次导航：预览卡片超出视口顶端（y=${box.y}）`)
      await dashes.nth(0).click()
      await p
        .waitForFunction(() =>
          document
            .querySelector('[data-turn-rail] nav button[aria-current]')
            ?.getAttribute('aria-label')
            ?.includes('第 1 轮'),
        )
        .catch(() => errors.push('轮次导航：点第一根横杠后没有跳到第一轮'))
      await p.mouse.move(10, 450)
      await card
        .waitFor({ state: 'detached', timeout: 3000 })
        .catch(() => errors.push('轮次导航：鼠标移开后预览没收起'))
      // 只有用户亲口发的消息才有横杠：面板推回的编译结果（role 也是 user）不算一轮
      const before = await dashes.count()
      await patchDemoOnce(p, 'turn-rail-panel', (db) => {
        for (const tk of db.tasks ?? [])
          if (!tk.parentTaskId && JSON.stringify(tk.messages ?? []).includes('再检查一下窄屏下会不会挤到标题'))
            tk.messages.push({
              id: 'ui-panel-build',
              role: 'user',
              agentId: '',
              step: '',
              text: '合并编译结果：通过',
              panel: 'build',
              tools: [],
              at: new Date().toISOString(),
            })
      })
      await p.reload()
      await dashes
        .nth(before - 1)
        .waitFor({ timeout: 8000 })
        .catch(() => {})
      const n = await dashes.count()
      if (n !== before) errors.push(`轮次导航：面板推回的消息不该有横杠（应 ${before} 根，实际 ${n} 根）`)
    }
  }

  // ---- 面板重启后首页问要不要全部继续（实测报告问题 18）----
  // 不真的重启：把一条顶层对话、一条子对话改成「面板重启时中断」并记进名单，首页只列顶层那条（子对话由父对话继续时连带拉起）
  {
    const p = await page({ width: 1440, height: 900 })
    await p.goto(base + '#/')
    await settle(p)
    // 真的重启留下的两样东西都造出来：对话停在「面板重启时中断」，退出前记下的名单（缓存目录里的文件）里有它们
    const pickTwo = (list) => ({
      top: list.find((x) => !x.parentTaskId && x.mode !== 'workflow' && !x.archived && !x.deletedAt),
      kid: list.find((x) => x.parentTaskId),
    })
    const picked = pickTwo((await readData(api)).tasks)
    const made = picked.top ? { title: picked.top.title, kid: picked.kid?.title ?? '' } : null
    if (!made) errors.push('重启后继续：预置数据里找不到顶层对话')
    else {
      // 前面几块真的起过对话（立即执行的计划、轮次导航的追问）：还在跑时不能改数据
      await stopAll(api)
      await patchData(api, (db) => {
        const { top, kid } = pickTwo(db.tasks)
        for (const x of [top, kid].filter(Boolean))
          Object.assign(x, { status: 'stopped', stopReason: 'restart', resolved: false })
      })
      const tasks = [picked.top, picked.kid].filter(Boolean).map((x) => ({ id: x.id, doing: '' }))
      mkdirSync(path.join(api.dataDir, 'cache'), { recursive: true })
      writeFileSync(
        path.join(api.dataDir, 'cache/interrupted-by-restart.json'),
        JSON.stringify({ at: new Date().toISOString(), acknowledged: false, tasks }),
      )
      await p.reload()
      const bar = p.getByRole('region', { name: '被面板重启打断的对话' })
      // 名单是页面加载后另取的，机器忙时会超过 check 默认等的 5 秒
      await bar.waitFor({ timeout: 15000 }).catch(() => errors.push('重启后继续：首页没有出现提示'))
      await check(p, '首页-重启后全部继续', ['上次面板关闭时有 1 个对话在运行，已经中断', '全部继续', '逐个看'])
      await bar.getByRole('button', { name: '逐个看', exact: true }).click()
      await check(p, '首页-重启后逐个看', [made.title])
      if (made.kid && made.kid !== made.title && (await bar.getByText(made.kid, { exact: true }).count()))
        errors.push('重启后继续：子对话不该出现在首页的名单里')
      await bar.getByRole('button', { name: '全部继续', exact: true }).click()
      await p
        .getByText('已继续 1 个对话')
        .first()
        .waitFor({ timeout: 8000 })
        .catch(() => errors.push('重启后继续：点「全部继续」后没有提示继续了几个'))
      await bar
        .waitFor({ state: 'detached', timeout: 5000 })
        .catch(() => errors.push('重启后继续：全部继续后提示没收起'))
      await check(p, '首页-全部继续之后')
    }
  }
})
