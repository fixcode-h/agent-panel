/**
 * 界面检查分片：项目：侧栏项目下拉、全部项目页排序和拖拽、浅色主题、文件面板、项目设置、AI 初始化、项目教训
 *
 * 和其他分片并行跑：每个分片自己起服务端、开浏览器，预置数据各自从头装（见 harness.mjs）。
 * 总入口 scripts/ui-check.mjs 并行跑全部分片并汇总。
 */
import assert from 'node:assert/strict'
import { runRealShard, dialogBottomSpaceProblems, pickProject, segmentedContrastProblems } from './harness.mjs'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { demoHome, seedDemo } from './seed/load.mjs'

/** AI 初始化的结果：写过的文件、测试步骤和推荐设置（和演示时代的样例一致） */
const INIT_RESULT = {
  name: '商城前台',
  description: '网上商城的前台页面：商品列表、详情、购物车和下单',
  type: 'general',
  reasons: { steps: 'package.json 里有 lint、test 和 e2e 三个脚本' },
  docRoot: 'docs',
  files: [
    { path: 'AGENTS.md', action: 'updated', summary: '补上常用命令和文档地图' },
    { path: 'docs/README.md', action: 'created', summary: '文档入口' },
    { path: 'docs/MODULE-MAP.md', action: 'created', summary: '模块地图：页面、购物车、接口' },
  ],
  steps: [
    { name: '代码检查', command: 'npm run lint', env: 'auto', quick: true },
    { name: '单元测试', command: 'npm test', env: 'auto', quick: true },
    { name: '端到端测试', command: 'npm run e2e', env: 'auto' },
  ],
  workflows: [
    { name: '默认', verdict: 'default', reason: 'Node 前端项目，日常改动走默认流程' },
    { name: 'Web 功能开发', verdict: 'optional', reason: '做整块新功能时用' },
    { name: 'Bug 修复', verdict: 'skip', reason: '项目里没有 Bug 记录目录' },
  ],
  settings: {
    eol: { value: 'lf', reason: '.editorconfig 里写的是 lf' },
    searchExclude: { value: ['coverage'], reason: '测试覆盖率报告不用搜' },
  },
}

/** 提取全局教训时 AI 给的那一条改动（来自项目教训 demo-lesson-4，改写成通用的说法） */
const GLOBAL_LESSON = {
  op: 'add',
  id: '',
  title: '后台命令报完成后先看用时',
  rule: '后台命令报完成后先看用时：比预期短很多多半是提前退出了，先读输出再往下做。',
  cause: '编译命令几秒就报完成，其实是参数错了直接退出',
  paths: [],
  sources: ['demo-lesson-4'],
}

/**
 * 项目目录里跟着仓库走的配置（项目设置、「技能与 MCP」页读它们）：两个技能、三个 Agent 各自的 MCP 配置、Pi 的项目配置和插件，
 * 再补上几条教训指着的目录（目录不在的教训会被当成过期）。写进 .git/info/exclude，不算没提交的改动。
 * 面板库里另有一份装成全局的（Claude Code 的用户配置）：github 和项目里的不一样，idea 一样
 */
function writeProjectConfigs(api, dir) {
  const put = (rel, text) => {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
    writeFileSync(path.join(dir, rel), text)
  }
  put(
    '.agents/skills/release-notes/SKILL.md',
    '---\nname: release-notes\ndescription: 按仓库的提交说明格式整理更新说明\n---\n\n按最近一次发布的提交整理，一条一行。\n',
  )
  put('.agents/skills/release-notes/template.md', '## 更新说明\n\n- \n')
  put('.claude/skills/shop-i18n/SKILL.md', '---\nname: shop-i18n\n---\n\n把界面文案补上英文。\n')
  const idea = { type: 'http', url: 'http://127.0.0.1:64342/stream' }
  const mcpServers = {
    github: {
      type: 'http',
      url: 'https://api.githubcopilot.com/mcp/',
      headers: { Authorization: 'Bearer your-token' },
    },
    filesystem: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '~/projects'] },
    idea,
  }
  put('.mcp.json', JSON.stringify({ mcpServers }, null, 2))
  const browser = { type: 'stdio', command: 'npx', args: ['-y', '@playwright/mcp'] }
  put('.vscode/mcp.json', JSON.stringify({ servers: { browser } }, null, 2))
  put(
    '.codex/config.toml',
    '[mcp_servers.postgres]\ncommand = "docker"\nargs = ["run", "-i", "--rm", "mcp/postgres"]\n',
  )
  put('.pi/skills/review/SKILL.md', '---\nname: review\ndescription: 提交前自查\n---\n\n按清单自查。\n')
  put('.pi/settings.json', JSON.stringify({ packages: ['npm:@team/pi-review-rules'] }, null, 2))
  for (const rel of ['src/payment/refund/index.ts', 'src/payment/notify/index.ts', 'src/pages/checkout/index.tsx'])
    put(rel, 'export {}\n')
  appendFileSync(
    path.join(dir, '.git/info/exclude'),
    ['.agents', '.claude', '.mcp.json', '.vscode', '.codex', '.pi', 'src/payment', 'src/pages/checkout'].join('\n') +
      '\n',
  )
  const globalFile = path.join(api.tmp, 'home/.claude.json')
  let root = {}
  try {
    root = JSON.parse(readFileSync(globalFile, 'utf8'))
  } catch {
    // 还没有用户配置：从空的开始
  }
  root.mcpServers = { ...root.mcpServers, github: { type: 'http', url: 'https://example.com/github-mcp/' }, idea }
  mkdirSync(path.dirname(globalFile), { recursive: true })
  writeFileSync(globalFile, JSON.stringify(root, null, 2))
}

await runRealShard(import.meta.filename, async ({ base, page, check, errors, settle, api }) => {
  await seedDemo(api)
  // AI 初始化、提取全局教训真的交给 CLI：提示词整段是面板拼的，假 CLI 照预先放在用户目录里的回答回（末尾的 JSON 就是结果）
  const shopDir = path.join(demoHome(api), 'code', 'web-shop')
  const replies = path.join(api.tmp, 'home/.fake-cli-replies')
  mkdirSync(replies, { recursive: true })
  const fenced = (value) => `\n\n\`\`\`json\n${JSON.stringify(value, null, 2)}\n\`\`\`\n`
  writeFileSync(
    path.join(replies, 'project-init.md'),
    `读完了项目：前端是 Vite + React，测试用 Vitest 和 Playwright。补全了 AGENTS.md，建好了文档入口和模块地图，推荐的设置在下面。${fenced(INIT_RESULT)}`,
  )
  writeFileSync(
    path.join(replies, 'global-lessons.md'),
    `挑出 1 条换个项目也适用的；按文件生效、或写着这个项目的文件和字段的没有提。${fenced({ changes: [GLOBAL_LESSON] })}`,
  )
  const p = await page({ width: 1440, height: 900 })
  await p.goto(base)
  // 侧栏方案 B：顶上是当前项目切换器，点开是项目下拉（搜索、新建项目、项目列表、全部项目），
  // 「全部项目」页是项目卡片，默认按添加时间排（演示项目的时间各不相同），拖动手柄能调整顺序并持久化
  const projectCards = () =>
    p.locator('[data-all-projects] [data-project-name]').evaluateAll((els) => els.map((e) => e.dataset.projectName))
  await p.goto(base)
  {
    const sw = p.locator('[data-project-switcher]')
    await sw.waitFor({ timeout: 10000 })
    await sw.click()
    const picker = p.locator('[data-project-picker]')
    await picker.waitFor({ timeout: 5000 })
    const firstRow = await picker.getByRole('button').nth(0).textContent()
    if (!/新建项目/.test(firstRow ?? '')) errors.push(`项目下拉：搜索框下面第一行不是「新建项目」（是「${firstRow}」）`)
    for (const name of ['商城前台', '运营后台', '全部项目', '管理项目分类'])
      if (!(await picker.getByText(name, { exact: true }).count())) errors.push(`项目下拉：没有「${name}」`)
    await check(p, '侧栏-项目下拉', ['新建项目', '全部项目'])
    // 搜索：只留名字或路径对得上的
    await picker.getByPlaceholder('搜索项目').fill('admin')
    if (await picker.getByText('商城前台', { exact: true }).count()) errors.push('项目下拉：搜索 admin 还列着商城前台')
    await check(p, '侧栏-项目下拉-搜索', ['运营后台'])
    await picker.getByText('运营后台', { exact: true }).click()
    await p
      .locator('[data-project-switcher]', { hasText: '运营后台' })
      .waitFor({ timeout: 5000 })
      .catch(() => errors.push('项目下拉：点了「运营后台」，切换器没换成它'))
    if (!/#\/projects\//.test(p.url())) errors.push('项目下拉：选了项目没有打开项目首页')
    // 图标栏只放通用入口，项目工具在侧栏里
    for (const name of ['技能与 MCP', '知识'])
      if (!(await p.locator('[data-sidebar]').getByRole('button', { name }).count()))
        errors.push(`项目工具：侧栏没有「${name}」`)
    await check(p, '侧栏-切换项目后', ['运营后台', '项目工具'])
    // 侧栏「知识」和项目设置 →「知识」是同一个组件：一样的页签、一样的教训列表（以前只有经验一页）
    await p.locator('[data-sidebar]').getByRole('button', { name: '知识', exact: true }).click()
    await p.locator('[data-project-knowledge]').waitFor({ timeout: 5000 })
    await check(p, '侧栏-知识整页', ['知识 · 运营后台', '教训', '经验', '候选', '去处', '提炼', '项目教训'])
    await p.locator('[data-project-knowledge]').getByRole('tab', { name: '经验' }).click()
    await check(p, '侧栏-知识整页-经验', ['项目经验'])
  }
  await p.goto(base + '#/projects')
  await p.locator('[data-all-projects] [data-project-name]').first().waitFor({ timeout: 10000 })
  const order0 = await projectCards()
  assert.deepEqual(
    order0.slice(0, 4),
    ['商城前台', '运营后台', '客户端主工程', '旧官网'],
    `全部项目：没有按添加时间排序：${order0.join('、')}`,
  )
  await check(p, '全部项目-按添加时间', ['商城前台', '运营后台'])
  // 图标栏能展开成带字的（分析稿 U4）：每格写名字，刷新后还是展开的；收起回到只有图标
  {
    const bar = p.locator('nav[aria-label="功能栏"]')
    const narrowW = (await bar.boundingBox())?.width ?? 0
    await bar.getByRole('button', { name: '图标旁显示名字', exact: true }).click()
    await bar
      .getByText('对话总览', { exact: true })
      .waitFor({ timeout: 3000 })
      .catch(() => {})
    for (const name of ['对话总览', '计划', '设置'])
      if (
        !(await bar
          .getByText(name, { exact: true })
          .isVisible()
          .catch(() => false))
      )
        errors.push(`图标栏：展开后没有写出「${name}」`)
    if (((await bar.boundingBox())?.width ?? 0) <= narrowW) errors.push('图标栏：展开后没有变宽')
    await check(p, '图标栏-展开')
    await p.reload()
    if (
      !(await bar
        .getByRole('button', { name: '只显示图标', exact: true })
        .isVisible()
        .catch(() => false))
    )
      errors.push('图标栏：刷新后没记住展开')
    await bar.getByRole('button', { name: '只显示图标', exact: true }).click()
    if (await bar.getByText('对话总览', { exact: true }).count()) errors.push('图标栏：收起后还写着名字')
    await p.locator('[data-project-switcher]').first().waitFor({ timeout: 10000 })
  }
  // 拖住「运营后台」的手柄，放到「商城前台」上：出现插入提示
  await p.goto(base + '#/projects')
  await p.locator('[data-all-projects] [data-project-name]').first().waitFor({ timeout: 10000 })
  const orderGrip = p.getByRole('button', { name: '拖动调整「运营后台」的顺序' })
  if (!(await orderGrip.count())) errors.push('全部项目-拖拽：没有拖拽手柄')
  else {
    // 无头浏览器的鼠标拖不出 HTML5 拖放，用脚本发拖放事件（和 UI 设计拖图片的写法一样）
    const fire = (type) =>
      p.evaluate((type) => {
        const target = document.querySelector('[data-all-projects] [data-project-name]')
        const r = target.getBoundingClientRect()
        target.dispatchEvent(
          new DragEvent(type, {
            bubbles: true,
            cancelable: true,
            dataTransfer: window.__dt,
            clientX: r.left + r.width / 2,
            clientY: r.top + r.height / 2,
          }),
        )
      }, type)
    await p.evaluate(() => {
      window.__dt = new DataTransfer()
      const handle = document.querySelector('[aria-label="拖动调整「运营后台」的顺序"]')
      handle.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: window.__dt }))
    })
    await p.waitForTimeout(150)
    await fire('dragover')
    await p.waitForTimeout(150)
    await check(p, '全部项目-拖拽插入提示')
    await fire('drop')
    await p.evaluate(() =>
      document
        .querySelector('[aria-label="拖动调整「运营后台」的顺序"]')
        ?.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: window.__dt })),
    )
    for (let i = 0; i < 40 && (await projectCards())[0] !== '运营后台'; i++) await p.waitForTimeout(50)
    const order1 = await projectCards()
    assert.deepEqual(order1.slice(0, 2), ['运营后台', '商城前台'], `拖拽后顺序不对：${order1.join('、')}`)
    await check(p, '全部项目-拖拽后顺序', ['运营后台', '商城前台'])
    // 刷新后仍是新顺序（读的是服务端存盘后的数据，见 harness.mjs 的 seedBridge）
    const saved = await p.evaluate(() => JSON.parse(localStorage.getItem('agent-panel-demo-v3') ?? '{}'))
    assert.ok(
      saved.projects?.every((x) => typeof x.sortOrder === 'number'),
      '拖拽后没有把顺序存下来',
    )
    await p.reload()
    await p.locator('[data-all-projects] [data-project-name]').first().waitFor({ timeout: 10000 })
    assert.deepEqual((await projectCards()).slice(0, 2), ['运营后台', '商城前台'], '刷新后顺序变了')
    await check(p, '全部项目-刷新后顺序', ['运营后台', '商城前台'])
  }
  // 深色下侧栏的模式切换（Agent / Chat / 设计）选中项要认得出来（用户反馈过「黑暗模式看不清」）
  await p.evaluate(() => document.documentElement.classList.add('dark'))
  errors.push(...(await segmentedContrastProblems(p, '侧栏-深色')))
  // 浅色主题
  await p.evaluate(() => document.documentElement.classList.remove('dark'))
  await p.goto(base + '#/projects')
  await check(p, '项目-浅色', ['任务'])
  // 新建对话时单独设用量上限（分析稿 A6）：输入框工具条上的图标，点开填 token 和费用；
  // 演示里默认的 CLI 自己报费用，不出「算不了费用」那句
  {
    await pickProject(p, '商城前台')
    // 项目首页和面板首页同一个样子：项目名、输入框，下面只列这个项目等你处理的和最近的对话
    {
      const home = p.locator('[data-project-home]')
      await home.waitFor({ timeout: 10000 }).catch(() => errors.push('项目首页：没有按首页样式显示'))
      await home
        .locator('[data-home-row]')
        .first()
        .waitFor({ timeout: 10000 })
        .catch(() => errors.push('项目首页：没有列出这个项目的对话'))
      const ids = await home.locator('[data-home-row]').evaluateAll((els) => els.map((e) => e.dataset.homeRow))
      const other = await p.evaluate((ids) => {
        const data = JSON.parse(localStorage.getItem('agent-panel-demo-v3') ?? '{}')
        const shop = data.projects?.find((x) => x.name === '商城前台')?.id
        return ids.filter((id) => (data.tasks ?? []).find((x) => x.id === id)?.projectId !== shop)
      }, ids)
      if (other.length) errors.push(`项目首页：列出了别的项目的对话（${other.join('、')}）`)
      await check(p, '项目首页-首页样式', ['商城前台', '等你处理'])
    }
    const chip = p.getByRole('button', { name: '这个对话的用量上限', exact: true })
    await chip.waitFor({ timeout: 10000 })
    await chip.click()
    const pop = p.locator('[data-conv-budget]')
    await pop.waitFor({ timeout: 5000 })
    await pop.getByLabel('token 上限（百万）').fill('2')
    await check(p, '新建对话-用量上限', ['这个对话的用量上限', 'token 上限（百万）', '费用上限（美元）'])
    if (await pop.locator('[data-no-cost]').count())
      errors.push('新建对话-用量上限：自己报费用的 CLI 不该写「算不了费用」')
    await p.keyboard.press('Escape')
    if (!/2M/.test((await chip.textContent()) ?? '')) errors.push('新建对话-用量上限：设了以后图标旁边没显示上限')
  }
  errors.push(...(await segmentedContrastProblems(p, '侧栏-浅色')))
  // 浅色主题下再看一眼 Token 用量（会话栏开着时在会话栏里）：分隔线、速度的颜色都要跟着主题
  {
    await p.goto(base)
    await p.getByText('购物车右上角', { exact: false }).first().click()
    await p.locator('[data-session-rail] [data-token-usage]').first().waitFor({ timeout: 10000 })
    await check(p, '任务-浅色-Token浮层', ['整个运行', '缓存命中'])
  }
  // 项目首页右侧的文件面板：首屏只读根目录一层，展开哪个目录才读哪一层，收起再展开用缓存。
  // 左侧栏原来的独立文件页已经去掉，这里验证的是同一套 FileExplorer
  {
    await p.goto(base)
    // #/projects 的地址里带项目 id，演示里的 id 每次生成都不一样，从侧栏点进去
    await pickProject(p, '商城前台')
    // 面板打开时才开始读文件：清掉之前页面记下的请求，再看打开面板读了哪几层
    // 读了哪几层从页面发出的请求里记（/project-files/<项目>/list?path=…）
    await p.evaluate(() => {
      window.__fileCalls = []
      if (window.__fileCallsOn) return
      window.__fileCallsOn = true
      const raw = window.fetch
      window.fetch = (input, init) => {
        const url = new URL(typeof input === 'string' ? input : input.url, location.href)
        if (/\/project-files\/[^/]+\/list$/.test(url.pathname))
          window.__fileCalls.push(url.searchParams.get('path') ?? '')
        return raw(input, init)
      }
    })
    await p.getByRole('button', { name: '显示文件', exact: true }).first().click()
    await p
      .locator('aside button[title="src"]')
      .first()
      .waitFor({ timeout: 8000 })
      .catch(() => {})
    const panel = p.locator('aside').filter({ has: p.getByPlaceholder('查找文件') })
    const calls = () => p.evaluate(() => (window.__fileCalls ?? []).filter((x, i, a) => a.indexOf(x) === i).join(','))
    const first = await calls()
    if (first !== '') errors.push(`文件面板：打开时不该读整棵树，实际读了「${first || '(根)'}」，应该只读根目录一层`)
    const row = (name) => panel.locator(`button[title="${name}"]`).first()
    // 根目录这一层有 src、tests 和几个文件，没有更深层的内容
    await row('src')
      .waitFor({ timeout: 8000 })
      .catch(() => errors.push('文件面板：根目录没有列出 src'))
    await row('tests')
      .waitFor({ timeout: 3000 })
      .catch(() => errors.push('文件面板：根目录没有列出 tests'))
    if (await row('src/App.tsx').count()) errors.push('文件面板：没展开 src 就列出了它下面的文件')
    if (await panel.getByText('共 20000 个文件', { exact: false }).count())
      errors.push('文件面板：还在显示全量文件数量')
    await check(p, '文件面板-根目录一层', ['src', 'README.md'])
    // 展开 src：这时才读 src 这一层
    await row('src').click()
    await row('src/App.tsx')
      .waitFor({ timeout: 8000 })
      .catch(() => errors.push('文件面板：展开 src 后没有读它这一层'))
    if (!(await calls()).split(',').includes('src')) errors.push('文件面板：展开 src 时没有请求这一层')
    await check(p, '文件面板-展开一层', ['api', 'App.tsx'])
    // 收起再展开：不重复请求
    await row('src').click()
    await row('src/App.tsx')
      .waitFor({ state: 'detached', timeout: 3000 })
      .catch(() => {})
    const before = await p.evaluate(() => (window.__fileCalls ?? []).length)
    await row('src').click()
    await row('src/App.tsx')
      .waitFor({ timeout: 3000 })
      .catch(() => {})
    const after = await p.evaluate(() => (window.__fileCalls ?? []).length)
    if (after !== before) errors.push(`文件面板：收起再展开又请求了一次（${before} → ${after}）`)
    // 名称搜索：还没展开的深层文件也能搜到，结果是平铺的
    await panel.getByPlaceholder('查找文件').fill('Restock')
    await panel
      .locator('button[title="src/components/RestockButton.tsx"]')
      .waitFor({ timeout: 8000 })
      .catch(() => errors.push('文件面板：名称搜索没有找到还没展开的深层文件'))
    await check(p, '文件面板-名称搜索', ['RestockButton'])
    await panel.getByPlaceholder('查找文件').fill('')
    await panel
      .locator('button[title="src/components/RestockButton.tsx"]')
      .waitFor({ state: 'detached', timeout: 3000 })
      .catch(() => {})

    // 右键菜单：文件行、文件夹行、空白处各一次；右键本身不能打开文件或展开目录
    const menu = () => p.locator('[role="menu"]')
    const menuText = async () => (await menu().innerText()).replace(/\s+/g, ' ')
    const closeMenu = async () => {
      await p.keyboard.press('Escape')
      await menu()
        .waitFor({ state: 'detached', timeout: 3000 })
        .catch(() => {})
    }
    // 点开 Markdown 文件：标题栏的「阅读 / 编辑」切换要排成一行、和 24px 的标题栏按钮一样高，
    // 不能被挤成一个字一行（「阅 / 读」竖着叠、撑出标题栏）；阅读时按 Markdown 渲染，切到编辑是源码
    {
      await row('README.md').click()
      const seg = p.getByRole('dialog').getByRole('radiogroup', { name: '阅读或编辑' })
      await seg.waitFor({ timeout: 8000 }).catch(() => errors.push('文件窗口：Markdown 文件没有「阅读 / 编辑」切换'))
      const m = await seg
        .evaluate((el) => {
          const btn = el.closest('[role="dialog"]')?.querySelector('button[aria-label="复制路径"]')
          return {
            h: el.getBoundingClientRect().height,
            btnH: btn?.getBoundingClientRect().height ?? 0,
            items: [...el.querySelectorAll('[role="radio"]')].map((b) => ({
              text: (b.textContent ?? '').trim(),
              h: b.getBoundingClientRect().height,
              lineH: parseFloat(getComputedStyle(b).lineHeight) || parseFloat(getComputedStyle(b).fontSize) * 1.5,
              textH: (() => {
                const r = document.createRange()
                r.selectNodeContents(b)
                return r.getBoundingClientRect().height
              })(),
            })),
          }
        })
        .catch(() => null)
      if (m) {
        if (Math.abs(m.h - m.btnH) > 1)
          errors.push(`文件窗口：「阅读 / 编辑」切换高 ${m.h}px，和标题栏按钮（${m.btnH}px）不一样高`)
        for (const it of m.items)
          if (it.textH > it.lineH * 1.5) errors.push(`文件窗口：「${it.text}」折成了多行（文字高 ${it.textH}px）`)
      }
      await check(p, '文件窗口-Markdown标题栏', ['阅读', '编辑'])
      // 标题目录（DocOutline）：阅读时右边是一列刻度，移上去展开成目录卡片，点标题跳过去
      {
        const dlg = p.getByRole('dialog')
        const rail = dlg.getByRole('button', { name: '文档目录' })
        await rail.waitFor({ timeout: 5000 }).catch(() => errors.push('标题目录：Markdown 阅读时右边没有标题刻度'))
        await check(p, '文件窗口-标题目录-收起')
        await rail.hover().catch(() => {})
        const nav = dlg.getByRole('navigation', { name: '文档目录' })
        await nav.waitFor({ timeout: 3000 }).catch(() => errors.push('标题目录：鼠标移上刻度没有展开目录'))
        const items = await nav
          .getByRole('button')
          .allInnerTexts()
          .catch(() => [])
        for (const h of ['示例商店', '快速开始', '页面', '发布'])
          if (!items.some((x) => x.trim() === h)) errors.push(`标题目录：目录里没有「${h}」`)
        await check(p, '文件窗口-标题目录-展开', ['快速开始', '已知问题'])
        await nav
          .getByRole('button', { name: '发布', exact: true })
          .click()
          .catch(() => {})
        await dlg
          .getByRole('heading', { name: '发布' })
          .evaluate(
            (h) =>
              new Promise((ok) => {
                // 平滑滚动：等标题停到视口里再量
                const t0 = performance.now()
                const tick = () => {
                  const r = h.getBoundingClientRect()
                  if ((r.top >= 0 && r.bottom <= innerHeight) || performance.now() - t0 > 2000) ok(null)
                  else requestAnimationFrame(tick)
                }
                tick()
              }),
          )
          .catch(() => {})
        const shown = await dlg
          .getByRole('heading', { name: '发布' })
          .evaluate((h) => {
            const r = h.getBoundingClientRect()
            return r.top >= 0 && r.bottom <= innerHeight
          })
          .catch(() => false)
        if (!shown) errors.push('标题目录：点「发布」没有跳到那一节')
        await p.mouse.move(5, 5)
      }
      // 弹窗自己的搜索（代码是虚拟渲染的，浏览器自带的查找搜不到屏幕外的行）：Ctrl+F 打开搜索框，
      // Markdown 阅读时在渲染好的文档里找；Esc 先关搜索框，弹窗还在
      {
        await p.keyboard.press('Control+f')
        const bar = p.getByRole('dialog').getByRole('search')
        await bar.waitFor({ timeout: 3000 }).catch(() => errors.push('文件搜索：Ctrl+F 没有打开搜索框'))
        await p.keyboard.type('已知问题')
        await bar
          .getByText('1 / 1')
          .waitFor({ timeout: 3000 })
          .catch(() => errors.push('文件搜索：Markdown 里没找到「已知问题」'))
        await check(p, '文件窗口-搜索', ['已知问题'])
        await p.keyboard.press('Escape')
        await bar
          .waitFor({ state: 'detached', timeout: 3000 })
          .catch(() => errors.push('文件搜索：按 Esc 没有关掉搜索框'))
        if (!(await p.getByRole('dialog').count())) errors.push('文件搜索：按 Esc 把弹窗也关了，应该只关搜索框')
      }
      await seg.getByRole('radio', { name: '编辑' }).click()
      await p
        .getByRole('dialog')
        .getByRole('textbox', { name: '文件内容' })
        .waitFor({ timeout: 3000 })
        .catch(() => errors.push('文件窗口：切到「编辑」没有出现源码编辑区'))
      await p.keyboard.press('Escape')
      await p
        .getByRole('dialog')
        .waitFor({ state: 'detached', timeout: 3000 })
        .catch(() => {})
    }
    // 长代码文件：阅读区按 80 行一块绝对定位，块的位置按量出来的行高算。弹窗打开时有缩放动画，
    // 量的时候要按排版尺寸量，否则下一块会往上盖住这一块的最后几行（用户 2026-11-15 报文字叠在一起）
    {
      await panel.getByPlaceholder('查找文件').fill('products.ts')
      await panel
        .locator('button[title="src/api/products.ts"]')
        .click({ timeout: 8000 })
        .catch(() => errors.push('文件窗口：名称搜索找不到 src/api/products.ts'))
      const dlg = p.getByRole('dialog')
      await dlg
        .locator('[data-line="81"]')
        .waitFor({ state: 'attached', timeout: 5000 })
        .catch(() => errors.push('文件窗口：长代码文件没有画出第 81 行'))
      await settle(p)
      const seam = await dlg
        .locator('[data-line="80"], [data-line="81"]')
        .evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => ({ top: r.top, bottom: r.bottom })))
        .catch(() => [])
      if (seam.length === 2 && Math.abs(seam[1].top - seam[0].bottom) > 1)
        errors.push(
          `文件窗口：第 80、81 行没接上（差 ${(seam[1].top - seam[0].bottom).toFixed(1)}px），块和块之间叠字或留缝`,
        )
      await p.keyboard.press('Escape')
      await dlg.waitFor({ state: 'detached', timeout: 3000 }).catch(() => {})
      await panel.getByPlaceholder('查找文件').fill('')
    }
    // 表格和树形：CSV 阅读时是表格，xlsx 是解析好的各张表（能切表），JSON 能切到树形
    {
      const dlg = p.getByRole('dialog')
      const closeDlg = async () => {
        await p.keyboard.press('Escape')
        await dlg.waitFor({ state: 'detached', timeout: 3000 }).catch(() => {})
      }
      await row('data').click()
      await row('data/products.csv').click()
      await dlg
        .getByRole('cell', { name: '机械键盘' })
        .waitFor({ timeout: 8000 })
        .catch(() => errors.push('文件窗口：CSV 没有按表格显示'))
      await check(p, '文件窗口-CSV表格', ['机械键盘', '表格'])
      await closeDlg()
      await row('data/stock.xlsx').click()
      await dlg
        .getByRole('tab', { name: /补货记录/ })
        .click({ timeout: 8000 })
        .catch(() => errors.push('文件窗口：xlsx 没有列出各张表'))
      await dlg
        .getByRole('cell', { name: '小林' })
        .waitFor({ timeout: 3000 })
        .catch(() => errors.push('文件窗口：xlsx 切到第二张表没有显示它的内容'))
      await check(p, '文件窗口-xlsx表格', ['补货记录', '小林'])
      await closeDlg()
      // 游戏配置表：自动认出 5 行表头、每行按角色上色并钉在顶上；列筛选只显示筛出来的行
      await row('data/C_HomeDecorationConfig.xlsx').click()
      await dlg
        .getByText(/表头 5 行（第 1–5 行），数据从第 6 行开始/)
        .waitFor({ timeout: 8000 })
        .catch(() => errors.push('文件窗口：游戏配置表没有认出 5 行表头'))
      const roles = await dlg.evaluate((d) =>
        ['modifier', 'side', 'type', 'name', 'comment'].map(
          (r) => d.querySelectorAll(`[role=row].sheet-role-${r}`).length,
        ),
      )
      if (roles.join() !== '1,1,1,1,1') errors.push(`文件窗口：表头各行的角色不对：${roles.join()}`)
      // 往下滚一大段，表头还在视野里（钉在顶上）
      await dlg.evaluate((d) => {
        const box = d.querySelector('.sheet-grid')?.parentElement
        if (box) box.scrollTop = 2000
      })
      await p.waitForTimeout(150)
      const pinned = await dlg.evaluate((d) => {
        const head = d.querySelector('[role=row].sheet-role-name')?.getBoundingClientRect()
        const box = d.querySelector('.sheet-grid')?.parentElement?.getBoundingClientRect()
        return !!head && !!box && head.top >= box.top && head.bottom <= box.bottom
      })
      if (!pinned) errors.push('文件窗口：往下滚后表头没有钉在顶上')
      await dlg.locator('[role=columnheader]', { hasText: /^C$/ }).hover()
      await dlg.getByRole('button', { name: '筛选和排序 C 列' }).click()
      const pop = p.getByRole('dialog').last()
      await pop.getByRole('checkbox', { name: '全选' }).click()
      await pop.getByRole('checkbox', { name: 'XS' }).click()
      await check(p, '文件窗口-表格列筛选', ['按值', 'XS'])
      await pop.getByRole('button', { name: '应用' }).click()
      await dlg
        .getByText('显示 30 / 120 行')
        .waitFor({ timeout: 3000 })
        .catch(() => errors.push('文件窗口：按值筛选后行数不对'))
      await check(p, '文件窗口-游戏配置表', ['表头 5 行', '显示 30 / 120 行'])
      await closeDlg()
      await row('package.json').click()
      await dlg
        .getByRole('radio', { name: '树形' })
        .click({ timeout: 8000 })
        .catch(() => errors.push('文件窗口：JSON 文件没有「树形」'))
      await dlg
        .getByRole('button', { name: '收起' })
        .first()
        .waitFor({ timeout: 3000 })
        .catch(() => errors.push('文件窗口：JSON 切到树形没有出现可折叠的节点'))
      await check(p, '文件窗口-JSON树形', ['devDependencies'])
      await closeDlg()
      await row('data').click()
    }
    // 文件行右键：出现菜单项，但文件没有被打开（没有弹出文件窗口）
    await row('package.json').click({ button: 'right' })
    await menu()
      .waitFor({ timeout: 5000 })
      .catch(() => errors.push('文件右键：没有弹出菜单'))
    const fileMenu = await menuText().catch(() => '')
    for (const item of ['打开', '复制相对路径', '复制绝对路径', '在文件夹中打开'])
      if (!fileMenu.includes(item)) errors.push(`文件右键：菜单里没有「${item}」`)
    if (await p.getByRole('dialog').count()) errors.push('文件右键：右键打开了文件窗口')
    await check(p, '文件面板-右键菜单')
    await closeMenu()
    if (await p.getByRole('dialog').count()) errors.push('文件右键：菜单项没点，文件窗口却开着')
    // 文件夹行右键：菜单是「展开」，目录没有被展开
    await row('tests').click({ button: 'right' })
    await menu()
      .waitFor({ timeout: 5000 })
      .catch(() => errors.push('文件夹右键：没有弹出菜单'))
    const dirMenu = await menuText().catch(() => '')
    for (const item of ['展开', '复制相对路径', '在文件夹中打开'])
      if (!dirMenu.includes(item)) errors.push(`文件夹右键：菜单里没有「${item}」`)
    // 第一项必须是「展开」；整行比较，避免「在文件夹中打开」里的「打开」被误判
    const dirItems = await menu()
      .locator('[role="menuitem"]')
      .evaluateAll((els) => els.map((e) => (e.textContent ?? '').trim()))
    if (dirItems[0] !== '展开') errors.push(`文件夹右键：第一项是「${dirItems[0]}」，不是「展开」`)
    if (dirItems.includes('打开')) errors.push('文件夹右键：出现了只给文件的「打开」')
    if (await row('tests/cart.test.ts').count()) errors.push('文件夹右键：右键把目录展开了')
    await check(p, '文件面板-文件夹右键菜单')
    await closeMenu()
    // 空白处右键：整棵树的菜单。
    // 行的按钮是整宽的，右上角又被搜索栏占着，所以在树的右键触发元素（min-h-full 那层）
    // 右下角的空白上点真实鼠标。每次先把滚动区滚到底，保证这块空白在视口里。
    const scroll = panel.locator('div.min-h-full').first().locator('..')
    const blankTrigger = () => panel.locator('div.min-h-full').first()
    const openBlankMenu = async (label) => {
      await scroll
        .evaluate((el) => {
          el.scrollTop = el.scrollHeight
        })
        .catch(() => {})
      const tb = await blankTrigger()
        .boundingBox()
        .catch(() => null)
      if (!tb) {
        errors.push(`${label}：找不到文件树容器`)
        return
      }
      await p.mouse.click(tb.x + tb.width - 24, tb.y + tb.height - 8, { button: 'right' })
      await menu()
        .waitFor({ timeout: 5000 })
        .catch(() => errors.push(`${label}：没有弹出菜单`))
    }
    await openBlankMenu('空白处右键')
    const blankMenu = await menuText().catch(() => '')
    for (const item of ['刷新', '全部展开', '全部收起', '复制项目路径', '在文件夹中打开'])
      if (!blankMenu.includes(item)) errors.push(`空白处右键：菜单里没有「${item}」`)
    await check(p, '文件面板-空白处右键菜单')
    await closeMenu()
    await menu()
      .first()
      .waitFor({ state: 'detached', timeout: 3000 })
      .catch(() => {})
    // 先测「全部收起」：此时 src 还开着，收起后子项应该消失
    await openBlankMenu('空白处右键')
    const collapse = menu().locator('[role="menuitem"]').filter({ hasText: '全部收起' })
    if (!(await collapse.count())) errors.push('空白处右键：没有「全部收起」')
    else {
      // 用真实鼠标点：Radix 的菜单项要按下和抬起都落在同一个元素上才触发
      const cb = await collapse.boundingBox()
      if (!cb) errors.push('空白处右键：「全部收起」不可见')
      else {
        await p.mouse.click(cb.x + cb.width / 2, cb.y + cb.height / 2)
        await menu()
          .first()
          .waitFor({ state: 'detached', timeout: 3000 })
          .catch(() => {})
        if (await p.locator('[role="menu"]').count())
          errors.push('空白处右键：点了「全部收起」菜单没有关闭（可能没点中）')
      }
    }
    await menu()
      .first()
      .waitFor({ state: 'detached', timeout: 3000 })
      .catch(() => {})
    const collapsedRows = await panel
      .locator('button[title="src/App.tsx"]')
      .count()
      .catch(() => 0)
    if (collapsedRows) errors.push('全部收起：收起后目录下面还显示着子项')
    // 收起后没有展开的目录：这一项应该变灰
    await openBlankMenu('空白处右键')
    const collapseItem = menu().locator('[role="menuitem"]').filter({ hasText: '全部收起' })
    const disabled = await collapseItem.getAttribute('data-disabled').catch(() => null)
    if (disabled === null) errors.push('全部收起：没有展开的目录时菜单项没有禁用')
    await p.keyboard.press('Escape')
    await menu()
      .first()
      .waitFor({ state: 'detached', timeout: 3000 })
      .catch(() => {})
    // 最后测「全部展开」。
    // 放在最后是因为展开后行会铺满可视区，右侧就不再有空白能点开菜单了。
    const beforeExpand = await calls()
    await openBlankMenu('空白处右键')
    const expandItem = menu().locator('[role="menuitem"]').filter({ hasText: '全部展开' })
    const eb = await expandItem.boundingBox().catch(() => null)
    if (!eb) errors.push('空白处右键：没有「全部展开」')
    else await p.mouse.click(eb.x + eb.width / 2, eb.y + eb.height / 2)
    await row('src/App.tsx')
      .waitFor({ timeout: 3000 })
      .catch(() => {})
    await settle(p)
    // 逐层往下读，机器忙时深层的请求晚一点才发：等到它为止，最多 5 秒
    let requested = []
    for (let i = 0; i < 25 && !requested.includes('Content/Script'); i++) {
      if (i) await p.waitForTimeout(200)
      requested = (await calls()).split(',').filter((x) => x && !beforeExpand.split(',').includes(x))
    }
    // 全部展开是逐层往下读的（FileTree 的 expandAll，有深度和个数上限）：之前没读过的深层目录这时也读了，
    // 而且没有撞到上限的提示。列表是虚拟滚动的，深层的行不一定都在页面里，按发出的请求认
    if (!requested.includes('Content/Script'))
      errors.push(`全部展开：没有读到深层目录 Content/Script，只读了「${requested.join('、')}」`)
    if (await panel.getByText(/只展开了|没有继续展开/).count()) errors.push('全部展开：小项目也提示撞到了上限')
    await check(p, '文件面板-全部展开')
    await p.keyboard.press('Escape')
  }
  // 项目设置：测试步骤和按 Agent 派生的参数都要能正常显示，不能溢出、不能串行
  writeProjectConfigs(api, shopDir)
  // 演示里只有「商城前台」配了测试步骤：先在项目下拉里切到它，侧栏「项目工具」标题上的齿轮是「项目设置」
  await pickProject(p, '商城前台').catch(() => errors.push('项目设置：切不到「商城前台」'))
  const settingsButton = p.locator('[data-sidebar]').getByRole('button', { name: '项目设置' })
  if (await settingsButton.count()) {
    await settingsButton.first().click()
    const dlg = p.getByRole('dialog')
    // 各分页滚到底的底部留白要和 dialogScrollClass 一致，最后一块不能被操作栏压住；
    // 测量方式和预期值都在 harness.mjs 里（预期值从 dialog.tsx 的 pb-N 读）
    const footSpace = async (label) => {
      errors.push(...(await dialogBottomSpaceProblems(p, `项目设置-底部留白（${label}）`)))
    }
    // 设置按左侧的页面分开：常规、必备角色、工作流、测试步骤各看一页
    await check(p, '项目设置-常规', ['推送到远端', '子对话隔离'])
    await footSpace('常规')
    // 文件索引那一块的分工说明（ADR 0081）：Agent 只调面板的 find，说明里不再列各家工具名
    await dlg.getByText('找文件、找代码的分工').scrollIntoViewIfNeeded()
    await check(p, '项目设置-常规-查找分工', ['找文件、找代码的分工', '都调面板的 find'])
    // 文件索引「增量更新」：盯着系统通知时增删已随通知同步，不逐个目录核对、马上回答（用户 2026-12-03 卡在「核对中」）
    // 「自动」在 Linux 上不盯（界面检查跑在 Linux 上），先选成总是用系统通知。设置要「确认」存下才生效：存完弹窗关了，重新打开再点
    const setWatch = async (label) => {
      await dlg.getByRole('combobox', { name: '盯着改动' }).click()
      await p.getByRole('option', { name: label, exact: true }).click()
      await dlg.getByRole('button', { name: '确认', exact: true }).click()
      await dlg.waitFor({ state: 'detached', timeout: 5000 }).catch(() => {})
      await settingsButton.first().click()
      await dlg.getByRole('button', { name: '增量更新' }).waitFor({ timeout: 5000 })
    }
    await setWatch('总是用系统通知')
    // 刚往项目目录里放了一批配置：先等这批随通知同步完（第一下可能赶上还在同步），提示收掉再点一次看
    await dlg.getByRole('button', { name: '增量更新' }).click()
    await p
      .locator('li[data-sonner-toast]')
      .first()
      .waitFor({ timeout: 10000 })
      .catch(() => {})
    await p
      .locator('li[data-sonner-toast]')
      .first()
      .waitFor({ state: 'detached', timeout: 15000 })
      .catch(() => {})
    await dlg.getByRole('button', { name: '增量更新' }).click()
    const refreshToast = p.locator('li[data-sonner-toast]').filter({ hasText: /索引已是最新|核对了 \d+ 个目录/ })
    await refreshToast
      .first()
      .waitFor({ timeout: 10000 })
      .catch(() => {})
    const watchedText = (await refreshToast.allInnerTexts()).join('；')
    if (!watchedText.includes('索引已是最新'))
      errors.push(`文件索引增量更新：盯着系统通知时没有马上提示「索引已是最新」，实际「${watchedText}」`)
    if (await dlg.getByText(/已核对 [\d,]+ \/ [\d,]+ 个目录/).count())
      errors.push('文件索引增量更新：盯着系统通知时还在逐个目录核对')
    // 不盯时才按目录核对
    await setWatch('不盯，按目录核对')
    await dlg.getByRole('button', { name: '增量更新' }).click()
    // 真的核对：示例仓库只有几十个目录，一瞬间就核对完，核对中的进度（状态卡的「已核对 n / 总数」、侧栏的百分比）
    // 来不及看到，只认结果：提示核对了几个目录，状态卡回到就绪、侧栏不留着「正在核对」
    await p
      .locator('li[data-sonner-toast]')
      .filter({ hasText: /核对了 \d+ 个目录/ })
      .first()
      .waitFor({ timeout: 10000 })
      .catch(() => errors.push('文件索引核对：不盯改动时没有提示「核对了 n 个目录」'))
    const sideBar = p.locator('[data-sidebar] button').filter({ hasText: /正在核对文件索引/ })
    await check(p, '项目设置-文件索引核对完')
    if (
      !(await dlg
        .getByText('已就绪', { exact: true })
        .waitFor({ timeout: 8000 })
        .then(
          () => true,
          () => false,
        ))
    )
      errors.push('文件索引核对：核对完没有回到「已就绪」')
    if (
      !(await sideBar.waitFor({ state: 'detached', timeout: 1500 }).then(
        () => true,
        () => false,
      ))
    )
      errors.push('文件索引核对：核对完侧栏还在「正在核对」')
    await setWatch('自动')
    // 能力（设计稿：Agent侧栏与项目管理重设计 6.3）：按项目生效的插件卡片（界面检查的服务端没装插件，不看卡片）、
    // MCP 和技能列表、右栏「交给 Agent 的」；项目目录里的技能和 MCP 配置挪到了项目工具的「技能与 MCP」页（下面单独测）
    await dlg.getByRole('button', { name: /^能力/ }).click()
    await check(p, '项目设置-能力', ['项目能力', 'MCP 工具', '技能', '交给 Agent 的', '始终启用'])
    await footSpace('能力')
    // Pi 的说明页上有「项目配置」信任三选一：演示项目里有 .pi/skills，选「跟随」时提示它不会加载（ADR 0050）
    await dlg.getByRole('button', { name: /^Pi\b/ }).click()
    await check(p, '项目设置-Pi项目配置', ['项目配置', '跟随 Pi', '这个项目里有 Pi 的项目配置：', '.pi/skills'])
    await dlg.getByRole('radio', { name: '信任', exact: true }).click()
    if (await dlg.getByText('这个项目里有 Pi 的项目配置', { exact: false }).count())
      errors.push('项目设置-Pi项目配置：选了「信任」还提示不会加载')
    await dlg.getByRole('radio', { name: '跟随 Pi', exact: true }).click()
    // 这个项目的插件：没选「信任」时提示不会加载（ADR 0050 第四期）
    await dlg.getByText('这个项目的插件', { exact: true }).first().scrollIntoViewIfNeeded()
    await check(p, '项目设置-Pi项目插件', ['npm:@team/pi-review-rules', '没选「信任」'])
    // 切回「能力」也正常（滚动区换了分支再回来）
    await dlg.getByRole('button', { name: /^能力/ }).click()
    await check(p, '项目设置-能力 再切回', ['项目能力'])
    await dlg.getByRole('button', { name: '必备角色', exact: true }).click()
    await check(p, '项目设置-必备角色', ['协调器', '执行', '文档', '评审', '测试验收', '版本控制'])
    await footSpace('必备角色')
    await dlg.getByRole('button', { name: '工作流', exact: true }).click()
    await check(p, '项目设置-工作流', ['AI 配置'])
    await footSpace('工作流')
    await dlg
      .getByRole('button', { name: /^测试步骤/ })
      .first()
      .click()
    // 适用改动：不符合这次改动的步骤会跳过（判定在 shared/test-steps.ts 的 stepApplies）
    await check(p, '项目设置-测试步骤', [
      'AI 生成步骤',
      'WSL 发行版',
      '小改动也跑',
      '按改动大小决定验证范围',
      // 完成依据的拦截开关（分析稿 A3）：默认关，开了 end_turn 前要跑过测试步骤
      '改了代码要跑过测试步骤才能结束',
      '每条可以写「适用改动」',
      // 范围三档（ADR 0020）：每条的选择器、头部那段说明（子对话只跑增量的那部分）都要显示出来。
      // 断言用页面上看得见的文字，悬停提示（title）不算
      '范围',
      '总是跑',
      '每条步骤选一个范围',
    ])
    await footSpace('测试步骤')
    // 「适用改动」能看见也能改：带出已配的 glob，而且逐字符敲第二条不会被归一化吞掉
    // （输入框保留原文、失焦才 parse；每次按键就 parse 再回显会把刚敲的逗号删掉）
    const applies = dlg.getByLabel('适用改动').first()
    assert.equal(await applies.inputValue(), '**/*.ts, **/*.tsx, **/package.json', '「适用改动」要带出已经配好的 glob')
    await check(p, '项目设置-适用改动')
    await applies.fill('**/*.cpp')
    await applies.pressSequentially(', **/*.h')
    assert.equal(await applies.inputValue(), '**/*.cpp, **/*.h', '手敲第二条 glob 时逗号不能被吞掉')
    await check(p, '项目设置-适用改动-手敲两条')
    // 知识 → 教训（教训、经验、候选、去处、提炼合成「知识」一项，页内页签）：演示项目里有手动记的和角色记的，按文件生效的显示范围
    await dlg.getByRole('button', { name: /^知识/ }).first().click()
    // 默认选中「默认」：只放一个标签都没有的教训；再点一次也不取消，带标签的在各自的标签里
    // （标签选择是组件库的 ChipGroup，单选小块是 radio）
    await check(p, '项目设置-项目教训', ['购物车相关改动同时改 legacy-cart', '默认', '加一条'])
    const defaultTab = dlg.getByRole('radio', { name: /^默认/ })
    await defaultTab.click()
    assert.equal(await defaultTab.getAttribute('aria-checked'), 'true', '再点一次选中的标签不能取消选中')
    await dlg.getByRole('radio', { name: /^支付/ }).click()
    // 命中记录（shared/knowledge-hits.ts）：演示里这条用上过 4 次
    await check(p, '项目设置-项目教训-标签页签', ['新增支付方式写进', '角色记录', 'src/payment/**', '用上 4 次'])
    assert.equal(
      await dlg.getByText('购物车相关改动同时改 legacy-cart').count(),
      0,
      '「支付」页签里不该有不带标签的教训',
    )
    // 路径已经不在的标「可能过期」，可以切成「很久没用上的在前」
    await dlg.getByRole('radio', { name: /^接口/ }).click()
    await dlg.getByRole('radio', { name: '很久没用上的在前' }).click()
    await check(p, '项目设置-项目教训-很久没用上', ['改接口字段时同步改 mock', '可能过期', '还没用上'])
    await dlg.getByRole('radio', { name: '原顺序' }).click()
    await dlg.getByRole('radio', { name: /^支付/ }).click()
    await footSpace('项目教训')
    // 知识 → 去处：按去处分组（钩子、停用、技能、AGENTS.md），已沉淀的标出沉淀后又犯了几次（ADR 0088）
    await dlg.getByRole('tab', { name: '去处' }).click()
    await check(p, '项目设置-知识-去处', [
      '转成钩子',
      '可以停用',
      '打包成技能：#支付',
      '写进项目 AGENTS.md',
      '又犯 1 次',
    ])
    await dlg.getByRole('tab', { name: '教训' }).click()
    // 项目说明和各个 CLI 的说明文件共用同一个滚动区分支（section === 'doc' || cli:），单独确认一次
    await dlg.getByRole('button', { name: /^项目说明/ }).click()
    // 说明文件是异步读的，编辑框出来再量，否则量到的是「正在读取…」那一行
    await dlg
      .locator('textarea')
      .first()
      .waitFor({ timeout: 10000 })
      .catch(() => errors.push('项目设置-项目说明：没有读到说明文件'))
    await check(p, '项目设置-项目说明')
    await footSpace('项目说明')
    // AI 初始化：演示项目已经初始化过，重新初始化后写过的文件和推荐设置按组列出，能逐项或全部应用
    await dlg.getByRole('button', { name: 'AI 初始化', exact: true }).click()
    await check(p, '项目设置-AI初始化', ['已于', '重新初始化'])
    await footSpace('AI 初始化')
    await dlg.getByRole('button', { name: '重新初始化' }).click()
    // 重新初始化后报告面板和「写入的文件」是异步算出来的，10 个分片并行时页面更慢、会超过 check 默认的 5 秒：
    // 把这条断言要的每一项都先等到再断言，免得界面还没渲染完就被当成没显示（见 docs/lessons/ui-check.md「等控件终态而不是等文案」）
    for (const text of ['写入的文件', 'AGENTS.md'])
      await p
        .getByText(text, { exact: false })
        .first()
        .waitFor({ timeout: 20000 })
        .catch(() => {})
    const reviewInit = p.getByRole('button', { name: '查看推荐并应用' })
    // 推荐面板要等对话跑完、结果解析完才出现（演示里实测 5~6 秒），先等面板再断言：
    // 不能指望 check 默认的 5 秒（见 docs/lessons/ui-check.md「等控件终态而不是等文案」）
    await p
      .locator('[data-analysis-panel="init"]')
      .waitFor({ timeout: 20000 })
      .catch(() => errors.push('AI初始化-对话：推荐面板一直没有出现'))
    await check(p, 'AI初始化-对话', ['写入的文件', 'AGENTS.md'])
    // 结果直接画在对话右侧的报告面板（下面的检查兜住它一定出现）；旧路径里的「查看推荐并应用」有就点一下
    if (await reviewInit.count()) await reviewInit.click({ timeout: 10000 }).catch(() => {})
    await check(p, 'AI初始化-推荐设置', ['初始化完成', '推荐设置', '全部应用', '工作流', '测试步骤'])
    await p
      .getByRole('button', { name: '全部应用' })
      .click()
      .catch(() => errors.push('AI 初始化：没有「全部应用」'))
    await check(p, 'AI初始化-全部应用', ['已应用'])
    // 应用之后计数和按钮要立刻跟上：待应用的项清零、没有可应用项时「全部应用」不可点。
    // 看的是对话右侧的报告面板（ProjectInitReport），文案是「和项目设置一致」
    const initPanel = p.locator('[data-analysis-panel="init"]')
    await initPanel
      .getByText('全部推荐都已和项目设置一致', { exact: false })
      .first()
      .waitFor({ timeout: 5000 })
      .catch(() => errors.push('AI 初始化：全部应用后没有显示「全部推荐都已和项目设置一致」'))
    if (await initPanel.getByText('项待应用').count()) errors.push('AI 初始化：全部应用后还显示「N 项待应用」')
    if (!(await initPanel.getByRole('button', { name: '全部应用' }).isDisabled()))
      errors.push('AI 初始化：没有可应用项时「全部应用」还能点')
    await check(p, 'AI初始化-全部应用后状态')
    await p
      .getByText('评估后不适用的工作流')
      .scrollIntoViewIfNeeded()
      .catch(() => {})
    await check(p, 'AI初始化-工作流评估', ['评估后不适用的工作流', '可选工作流'])
    await p.keyboard.press('Escape')
    // 项目设置弹窗和里面的 AI 窗口叠着：一次 Escape 只关最上面那层，关到一层不剩再去点项目首页的输入框
    for (let i = 0; i < 3 && (await p.locator('[role="dialog"][data-state="open"]').count()); i++) {
      await p.keyboard.press('Escape')
      await settle(p).catch(() => {})
    }
    // 项目工具「技能与 MCP」（#/projects/<id>/capabilities，设计稿 B3）：只有一排「全部 / 技能 / MCP」筛选，
    // 项目自己的和从全局继承的分两块；原来「项目技能」「项目 MCP」页签的操作都在「项目自己的」行上（用户 2026-11-17）
    const projectHash = await p.evaluate(() => location.hash)
    await p.evaluate((h) => (location.hash = `${h.split('/').slice(0, 3).join('/')}/capabilities`), projectHash)
    await check(p, '技能与MCP-全部', ['技能与 MCP', '项目自己的', '从全局继承', 'release-notes', 'agent-panel'])
    if (await p.getByRole('radio', { name: '项目技能' }).count())
      errors.push('技能与 MCP：还留着上面那排「项目技能」页签')
    await p.getByRole('radio', { name: /^技能 \d+$/ }).click()
    await check(p, '技能与MCP-技能', ['release-notes', 'shop-i18n', '新建技能'])
    await p.getByRole('radio', { name: /^MCP \d+$/ }).click()
    // idea 在项目里也有、却装成了全局：标「全局生效」并给「改为只在本项目」；全局那块不再重复列它
    await check(p, '技能与MCP-MCP', ['和面板里的不同', '全局生效', '改为只在本项目', '全部导入 MCP'])
    await p.getByRole('button', { name: '改为只在本项目' }).first().click()
    await p.getByRole('dialog').getByRole('button', { name: '改为只在本项目' }).click()
    await p
      .getByRole('dialog')
      .waitFor({ state: 'hidden', timeout: 5000 })
      .catch(() => {})
    if (await p.getByText('全局生效', { exact: true }).count())
      errors.push('技能与 MCP：改为只在本项目后还标着「全局生效」')
    await check(p, '技能与MCP-改为只在本项目后')
    // 新建、删掉一个技能：左边栏那一行的数字跟着变（它自己读一份，以前要换个项目才更新）
    const ownCount = async () =>
      Number(
        /(\d+) \+ 继承/.exec(
          await p
            .getByRole('button', { name: /技能与 MCP/ })
            .first()
            .innerText(),
        )?.[1],
      )
    const before = await ownCount()
    const follows = (n, what) =>
      api
        .waitFor(async () => (await ownCount()) === n, { label: what, timeout: 8000 })
        .catch(() => errors.push(`技能与 MCP：${what}以后左边栏的数字没跟着变`))
    await p.getByRole('radio', { name: /^全部 \d+$/ }).click()
    await p.getByRole('button', { name: '新建技能' }).click()
    await p.getByPlaceholder('release-notes').fill('count-check')
    await p.getByPlaceholder('例如：按团队约定写提交说明，先看改动再写').fill('核对数字用')
    await p.getByRole('dialog').getByRole('button', { name: '创建' }).click()
    await follows(before + 1, '新建技能')
    await p.getByRole('button', { name: '删除 count-check' }).click()
    await p.getByRole('dialog').getByRole('button', { name: '删除', exact: true }).click()
    await follows(before, '删除技能')
    // 从项目页添加一个和全局工具同名的：和「MCP 工具」页一样提示、存不了（以前会把那条连令牌一起盖掉）
    await p.getByRole('button', { name: '添加 MCP' }).click()
    await p.getByPlaceholder('github', { exact: true }).fill('github')
    await p.getByPlaceholder('npx', { exact: true }).fill('npx')
    await check(p, '技能与MCP-添加重名', ['添加 MCP 工具', '已经有同名的工具了'])
    if (await p.getByRole('dialog').getByRole('button', { name: '保存' }).isEnabled())
      errors.push('技能与 MCP：和全局工具同名也能保存')
    await p.getByRole('dialog').getByRole('button', { name: '取消' }).click()
    await p.getByRole('dialog').waitFor({ state: 'hidden', timeout: 5000 })
    await p.evaluate((h) => (location.hash = h), projectHash)
    await settle(p).catch(() => {})
    // 项目首页：和首页一样列等你处理的对话；输入和已有对话是同一件事的要求时，提示可以直接发过去
    await p.locator('#task-prompt').click()
    await p.keyboard.type('到货通知的按钮在详情页上点了没反应')
    await check(p, '项目首页-相关对话', ['发到这里', '等你处理'])
    await p.keyboard.press('ControlOrMeta+a')
    await p.keyboard.press('Backspace')
    // 项目首页的项目教训：点一条打开项目设置的「教训」并展开它，改写过的带改写记录
    await p.getByText('项目教训 · ', { exact: false }).first().scrollIntoViewIfNeeded()
    await check(p, '项目首页-项目教训', ['项目教训 · 9', '已改写', '后台命令报完成后先看用时'])
    await p
      .getByRole('button', { name: /新增支付方式写进/ })
      .first()
      .click()
    await check(p, '项目教训-改写记录', ['改写记录', '为什么改', '提取全局教训'])
    // 提取全局教训：AI 给出的改动逐条勾选，确认后写进去
    await p.getByRole('button', { name: '提取全局教训' }).first().click()
    await p.getByText('把这个项目里换个项目也适用的教训提取出来').first().click()
    await check(p, '提取全局教训', ['确认写入全局教训', '新加'])
    await p.getByRole('button', { name: '确认写入全局教训' }).click()
    await check(p, '提取全局教训-已写入', ['条全局教训'])
    await p.keyboard.press('Escape')
  } else errors.push('项目设置：项目页上没有「项目设置」按钮')

  // 新建项目：没单独选工作流时按「通用项目」算（正式版启动时自动装好，演示里先手动添加），
  // 初始化完不应用任何推荐（比如推荐都和当前一致、「全部应用」没东西可点）也要能点「创建」
  await p.goto(base + '#/workflows')
  await p.getByRole('button', { name: '添加内置或导入的工作流' }).first().click()
  await p.getByRole('menuitem', { name: '从内置工作流添加' }).click()
  await p
    .getByRole('dialog')
    .locator('li', { has: p.getByText('通用项目', { exact: true }) })
    .getByRole('button', { name: '添加', exact: true })
    .click()
  await p.getByRole('dialog').waitFor({ state: 'hidden', timeout: 20000 })
  await p.goto(base + '#/projects')
  const createButton = () => p.getByRole('dialog').getByRole('button', { name: '创建', exact: true })
  // 「全部项目」页右上角的「新建项目」（侧栏里的在项目下拉里）；建好后会切到新项目，每次先回到这一页
  const newProject = async (dirPath) => {
    if (!/#\/projects$/.test(p.url())) await p.goto(base + '#/projects')
    await p.getByRole('button', { name: '新建项目' }).first().click()
    await p.getByRole('dialog').getByLabel('本地目录').fill(dirPath)
  }
  const createdProject = () =>
    p
      .getByRole('dialog')
      .waitFor({ state: 'detached', timeout: 5000 })
      .catch(() => errors.push('新建项目：点「创建」后弹窗没关（创建失败）'))
  // 还没建成项目的目录：没初始化过的几个（各走一种建法），一个已经有初始化写好的 AGENTS.md
  const freshDir = (name) => {
    const dir = path.join(demoHome(api), 'code', name)
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'README.md'), `# ${name}\n`)
    return dir
  }
  const helperDir = path.join(demoHome(api), 'code', 'lua-helper')
  mkdirSync(path.join(helperDir, 'docs'), { recursive: true })
  writeFileSync(path.join(helperDir, 'AGENTS.md'), '# lua-helper · 开发约定\n\n模块地图见 docs/MODULE-MAP.md。\n')
  writeFileSync(path.join(helperDir, 'docs/MODULE-MAP.md'), '# 模块地图\n')
  // 没初始化只提醒，不拦着创建（用户 2026-12-26）；没有能用的目录还是不能创建
  await newProject('')
  await check(p, '新建项目-没选目录', ['先选好本地目录。'])
  assert.equal(await createButton().isDisabled(), true, '新建项目：没选目录时「创建」应该不能点')
  await p
    .getByRole('dialog')
    .getByLabel('本地目录')
    .fill(path.join(demoHome(api), 'code', 'no-such-dir'))
  await p.getByRole('dialog').locator('footer').getByText('目录不存在或不是文件夹').waitFor({ timeout: 5000 })
  assert.equal(await createButton().isDisabled(), true, '新建项目：目录不存在时「创建」应该不能点')
  await p.getByRole('dialog').getByLabel('本地目录').fill(freshDir('notes'))
  await check(p, '新建项目-未初始化', ['还没有 AI 初始化，建议做一次', '建议先 AI 初始化项目'])
  assert.equal(await createButton().isDisabled(), false, '新建项目：没初始化时「创建」应该能点')
  await createButton().click()
  await createdProject()
  // 建好以后在项目首页还提醒着，点了直接到「AI 初始化」页；不初始化也能照常保存设置
  await check(p, '新建项目-未初始化就创建', ['notes', '还没有 AI 初始化'])
  await p.locator('[data-project-home]').getByRole('button', { name: '还没有 AI 初始化' }).click()
  await check(p, '项目设置-未初始化', ['项目设置 · notes', '这个项目还没有初始化'])
  await p.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).click()
  await p.getByRole('dialog').waitFor({ state: 'detached', timeout: 5000 })

  // 先初始化、应用推荐再创建。途中关掉了新建弹窗：应用时重新打开它，目录、名称都还在
  // includeHidden：设置弹窗开着时它外面的都标了 aria-hidden，浮条照样看得见、点得到
  // 只认新建时的 AI 窗口：在项目对话里做的那种，浮条叫「AI 分析：AI 初始化项目：…」
  const floating = p.getByRole('group', { name: /用 AI 优化「AI 初始化项目」/, includeHidden: true })
  // 浮条就在提示条的位置：点完鼠标留在那儿，上一条提示的自动关闭会一直停着，盖住「查看推荐并应用」，所以挪开
  const expand = async () => {
    await floating
      .getByRole('button', { name: '展开', includeHidden: true })
      .click({ timeout: 5000 })
      .catch(() => errors.push('新建项目：关掉设置、或者打开别的项目的设置以后，初始化的浮条没了'))
    await p.mouse.move(400, 300)
  }
  const initThenMinimize = async (dirPath) => {
    await newProject(dirPath)
    await p.getByRole('dialog').getByRole('button', { name: 'AI 初始化项目' }).first().click()
    await p.getByRole('button', { name: '最小化' }).click()
  }
  const applyInit = p.getByRole('button', { name: '查看推荐并应用' })
  await initThenMinimize(freshDir('blog'))
  await p.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click()
  await p.getByRole('dialog').waitFor({ state: 'detached', timeout: 5000 })
  await expand()
  await applyInit.click({ timeout: 20000 }).catch(() => errors.push('新建项目：等不到「查看推荐并应用」'))
  await check(p, '新建项目-初始化完成', ['初始化完成', '推荐设置'])
  if (await createButton().isDisabled()) errors.push('新建项目：初始化完成后「创建」还是不能点')
  else {
    await createButton().click()
    await createdProject()
    await check(p, '新建项目-已创建', ['blog'])
    if (await p.locator('[data-project-home]').getByText('还没有 AI 初始化').count())
      errors.push('新建项目：初始化过了，项目首页还提醒没初始化')
  }

  // 初始化还在跑就点「创建」：会话跟着建好的项目走，打开别的项目的设置也不停掉它，结果应用到这个项目、不多建一个同名的
  // （目录名里的 SLOW 让假 CLI 跑 10 秒）
  const stopped = (what) =>
    floating
      .waitFor({ state: 'detached', timeout: 5000 })
      .catch(() => errors.push(`新建项目：${what}，它的初始化还在跑`))
  await initThenMinimize(freshDir('SLOW-wiki'))
  await createButton().click()
  await createdProject()
  await p.goto(base + '#/projects')
  await p.locator('[data-all-projects] [data-project-name="运营后台"]').click()
  await p.getByRole('button', { name: '项目设置' }).first().click()
  await check(p, '新建项目-初始化中开别的项目', ['项目设置 · 运营后台'])
  // 这个项目改了还没保存就去应用：先提示，不换过去把改动丢掉
  await p.getByRole('dialog').getByLabel('名称').fill('运营后台改名')
  await expand()
  await applyInit.click({ timeout: 30000 }).catch(() => errors.push('新建项目：先创建后等不到「查看推荐并应用」'))
  await check(p, '新建项目-别的项目没保存就应用', ['还有没保存的修改，先保存或取消再应用'])
  await p.getByRole('button', { name: '最小化' }).click()
  assert.equal(
    await p.getByRole('dialog').getByLabel('名称').inputValue(),
    '运营后台改名',
    '新建项目：应用别的项目的初始化结果，把正在改的项目设置丢掉了',
  )
  await p.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click()
  await p.getByRole('dialog').waitFor({ state: 'detached', timeout: 5000 })
  await expand()
  // 刚才那条提示在右下角，正好盖住按钮
  await p
    .locator('[data-sonner-toast]')
    .getByRole('button', { name: '关闭' })
    .first()
    .click({ timeout: 2000 })
    .catch(() => {})
  await p.mouse.move(400, 300)
  await applyInit.click({ timeout: 10000 })
  await check(p, '新建项目-先创建后应用', ['项目设置 · SLOW-wiki', '初始化完成', '推荐设置'])
  await p.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).click()
  await p.getByRole('dialog').waitFor({ state: 'detached', timeout: 5000 })
  await p.goto(base + '#/projects')
  await p.locator('[data-all-projects] [data-project-name="SLOW-wiki"]').first().waitFor({ timeout: 5000 })
  assert.equal(
    (await projectCards()).filter((name) => name === 'SLOW-wiki').length,
    1,
    '新建项目：初始化还在跑就创建，应用结果后多出同名项目',
  )

  // 初始化开始以后换了目录再创建：在做的是原来那个目录，不能把新项目标成初始化过
  await initThenMinimize(freshDir('SLOW-wrong'))
  await p.getByRole('dialog').getByLabel('本地目录').fill(freshDir('SLOW-moved'))
  await createButton().click()
  await createdProject()
  await stopped('创建前换了目录')
  await check(p, '新建项目-创建前换目录', ['SLOW-moved', '还没有 AI 初始化'])
  // 建好以后从提醒补做：在项目对话里跑。做完时开着的是别的项目的设置，结果记到它自己的项目上，不填进开着的那个
  await p.locator('[data-project-home]').getByRole('button', { name: '还没有 AI 初始化' }).click()
  await p.getByRole('dialog').getByRole('button', { name: 'AI 初始化项目' }).click()
  await p.getByRole('button', { name: '最小化' }).click()
  await p.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click()
  await p.getByRole('dialog').waitFor({ state: 'detached', timeout: 5000 })
  await p.goto(base + '#/projects')
  await p.locator('[data-all-projects] [data-project-name="运营后台"]').click()
  await p.getByRole('button', { name: '项目设置' }).first().click()
  await p.getByRole('dialog').getByText('项目设置 · 运营后台').waitFor({ timeout: 5000 })
  const saved = async () => (await api.call('GET', '/projects')).find((x) => x.name === 'SLOW-moved')?.initResult
  await api
    .waitFor(saved, { label: '补做的初始化记到自己的项目上', timeout: 30000 })
    .catch(() => errors.push('新建项目：补做初始化时开着别的项目的设置，结果没有记到自己的项目上'))
  await check(p, '新建项目-补做时开着别的项目', ['项目设置 · 运营后台', '基本信息'])
  if (await p.getByRole('dialog').getByText('初始化完成', { exact: true }).count())
    errors.push('新建项目：补做初始化的结果填进了当时开着的别的项目')
  await p.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click()
  await p.getByRole('dialog').waitFor({ state: 'detached', timeout: 5000 })
  // 初始化还在跑就把项目删了：跟着停，不接着往那个目录里写
  await initThenMinimize(freshDir('SLOW-gone'))
  await createButton().click()
  await createdProject()
  await floating.waitFor({ timeout: 5000 })
  await p.getByRole('button', { name: '项目设置' }).first().click()
  await p.getByRole('dialog').getByRole('button', { name: '删除项目' }).click()
  await p
    .getByRole('dialog')
    .filter({ hasText: '放进回收站' })
    .getByRole('button', { name: '删除', exact: true })
    .click()
  await p.getByRole('dialog').first().waitFor({ state: 'detached', timeout: 5000 })
  await stopped('项目已经删掉')
  await check(p, '新建项目-初始化中删掉')

  // 目录里已有初始化写好的 AGENTS.md 和文档：认出来，不用再初始化就能创建
  await newProject(helperDir)
  // 目录检查完「创建」才能点：先等它，再看提醒在不在（检查完之前本来就没有提醒）
  await p
    .getByRole('dialog')
    .getByRole('button', { name: '创建', exact: true, disabled: false })
    .waitFor({ timeout: 5000 })
    .catch(() => errors.push('新建项目：目录已经初始化过，「创建」还是不能点'))
  await p
    .getByRole('dialog')
    .getByText('还没有 AI 初始化')
    .waitFor({ state: 'detached', timeout: 5000 })
    .catch(() => errors.push('新建项目：目录已经初始化过，还提醒先初始化'))
  await p.getByRole('dialog').getByRole('button', { name: 'AI 初始化', exact: true }).click()
  await check(p, '新建项目-目录已初始化', ['目录已经初始化过', '重新初始化'])
  await p.keyboard.press('Escape')
})
