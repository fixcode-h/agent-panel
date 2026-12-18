/**
 * 任务页（对话页）分片共用的开场和操作。
 *
 * 02-task / 02b-subagent / 02c-element-pick 三片都从同一个页面状态开始：
 * 打开面板、点开「购物车右上角」那条父对话。拆成多个文件后各片自己重建前置状态，
 * 不依赖别的分片先跑过，也不需要谁先跑谁后跑。
 *
 * 这个文件不以数字开头，不会被 scripts/ui-check.mjs 当成一个分片收录。
 */
/** 演示数据里那条父对话：列表项和页面标题都以这句开头 */
export const CART_CONVERSATION = '购物车右上角'

/** 任务页的默认视口：窄屏用例会自己再改 */
/** 页面里读写预置数据用的 localStorage 键（scripts/ui/harness.mjs 把它桥到服务端的数据） */
const DEMO_KEY = 'agent-panel-demo-v3'

export const TASK_VIEWPORT = { width: 1440, height: 900 }

/**
 * 开一个页面、进入那条父对话，返回这个 page。
 * afterOpen 在点开对话之后、等输入框之前调用：加载日志这类「打开瞬间才看得到」的断言要在那里做。
 * beforeOpen 在点开之前调用：不到一秒就消失的东西，点开之后再去看会赶不上，要在这里先在页面里装好记录。
 */
export async function openCartTask(
  { base, page, errors },
  { viewport = TASK_VIEWPORT, beforeOpen, afterOpen, devMode = false } = {},
) {
  const p = await page(viewport)
  await p.goto(base)
  const conv = p.getByText(CART_CONVERSATION, { exact: false }).first()
  const listed = () =>
    conv.waitFor({ timeout: 15000 }).then(
      () => true,
      () => false,
    )
  let found = await listed()
  // 开发者模式：加载日志（分步面板、后台胶囊）只在开发者模式里显示。演示数据生成后改设置再整页导航。
  // 改设置要放在下一次导航、页面脚本运行之前（patchDemoOnce）：列表项出现时演示数据的种子任务可能还在写盘，
  // 这时直接改 localStorage，机器慢时会被内存里没开开发者模式的那份盖回去（CI 上 PR #253 偶发失败的原因）
  if (found && devMode) {
    await patchDemoOnce(p, 'dev-mode', (db) => {
      db.settings = { ...db.settings, developerMode: true }
    })
    await p.goto(base)
    found = await listed()
  }
  // 列表项都没出来就别接着 click：click 会白等 30 秒默认超时、抛错穿到 catch 分支，
  // 这条更有用的提示反而看不到。直接返回，后面每一步各自报出找不到元素，分片照样以失败结束
  if (!found) {
    errors.push('任务页：演示数据没生成出来（找不到对话列表项）')
    return p
  }
  await beforeOpen?.(p)
  await conv.click()
  await afterOpen?.(p)
  await p
    .locator('#follow-up')
    .waitFor({ timeout: 10000 })
    .catch(() => errors.push('任务页：点开对话后没有出现输入框'))
  return p
}

/**
 * 在下一次导航、页面脚本运行之前改一次演示数据（addInitScript），之后的导航不再改。
 * 为什么不在页面里直接改 localStorage 再导航：当前页还在跑的请求可能把数据又改回去（种子任务收尾、
 * 执行中的对话），改动会被盖掉，机器慢时更容易撞上。只改一次：同一片后面的用例还会自己改回去，不能每次导航都覆盖。
 * patch 在浏览器里运行，只能用参数 db，不能引用外面的变量。
 */
export async function patchDemoOnce(p, name, patch) {
  await p.addInitScript(
    ([k, flag, src]) => {
      try {
        if (sessionStorage.getItem(flag)) return
        const db = JSON.parse(localStorage.getItem(k) ?? 'null')
        if (!db) return
        // oxlint-disable-next-line no-new-func -- 界面检查脚本：把 Node 里写的改法带进页面执行
        new Function('db', `(${src})(db)`)(db)
        localStorage.setItem(k, JSON.stringify(db))
        sessionStorage.setItem(flag, '1')
      } catch {
        // 存储读不了或演示数据坏了：这一步不改，后面的断言会报出来
      }
    },
    [DEMO_KEY, `ui-check-patched:${name}`, patch.toString()],
  )
}

/** 中间打开的子对话（页签）：父对话页签在前台时它是隐藏的，读屏树里没有 */
export const childView = (p) => p.getByRole('region', { name: '子对话' })

/** 右栏页签条上关闭子对话的按钮（子对话在右栏开页签，和项目文件、本对话改动并排） */
export const closeChildTab = (p) =>
  p.getByRole('tablist', { name: '文件视图' }).getByRole('button', { name: '关闭子对话', exact: true })

/**
 * 任务页上的常用操作，绑定到一个 page 上。
 * 三片各自用自己那个 page 调一次，不共享状态。
 */
export function taskPageHelpers(p, { settle, errors }) {
  /** 宽屏标题栏的文件按钮：文件面板默认收起，后面的用例要自己先把它点开 */
  const openFiles = async () => {
    const open = p.getByRole('button', { name: '显示文件', exact: true })
    if (await open.count()) {
      await open.click()
      await settle(p)
    }
  }

  /**
   * 等页面上的提示（toast）全部退场再点标题栏的按钮。
   * 两件事一起做，缺一不可：
   * - 提示在右上角，和「任务进度」这类标题栏按钮抢同一个位置，还挂着时会拦掉点击
   *   （CI 的 30 秒超时就是这条：locator resolved 到了按钮，但点击被 [data-sonner-toast] 截走）
   * - sonner 在鼠标悬停在提示上时会把自动关闭的计时冻住（expanded），只等不动手就永远等不到，
   *   所以先把指针挪回左上角再等
   */
  const waitToastsGone = async () => {
    await p.mouse.move(0, 0)
    await p
      .waitForFunction(() => document.querySelectorAll('[data-sonner-toast]').length === 0, undefined, {
        timeout: 15000,
      })
      .catch(() => errors.push('提示：15 秒内没有全部退场（会挡住后面的点击）'))
  }

  /** 刷新后回到购物车那个任务页：当前路由就是任务页，等它画出来；没回到任务页时从列表点进去 */
  const backToTask = async () => {
    const token = p.locator('[title="Token 用量"], [data-token-usage]').first()
    if (
      await token.waitFor({ timeout: 5000 }).then(
        () => true,
        () => false,
      )
    ) {
      await openFiles()
      return
    }
    await p.getByText(CART_CONVERSATION, { exact: false }).first().click()
    await token.waitFor({ timeout: 5000 }).catch(() => {})
    await openFiles()
  }

  /** Esc 关掉弹层之后等它真的卸载，再点下面的东西 */
  const closed = () =>
    p
      .getByRole('dialog')
      .first()
      .waitFor({ state: 'detached', timeout: 3000 })
      .catch(() => {})

  /**
   * 把「更多操作」菜单里的一项钉到标题栏（钉子所有对话共用、记在本机）。
   * 标题栏默认只钉「状态」和「会话栏」（分析稿 U4），要点标题栏上的「对话进程」「任务进度」先钉上
   */
  const pinHeader = async (name) => {
    if (await p.getByRole('button', { name, exact: true }).count()) return
    await p.getByRole('button', { name: '更多操作', exact: true }).first().click()
    await p
      .getByRole('button', { name: `钉在标题栏：${name}`, exact: true })
      .click({ timeout: 5000 })
      .catch(() => errors.push(`标题栏：菜单里没有能钉上的「${name}」`))
    await p.keyboard.press('Escape')
    await p
      .getByRole('menu')
      .first()
      .waitFor({ state: 'detached', timeout: 3000 })
      .catch(() => {})
    await settle(p)
  }

  return { openFiles, waitToastsGone, backToTask, closed, pinHeader }
}
