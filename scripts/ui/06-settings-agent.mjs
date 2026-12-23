/**
 * 界面检查分片：设置：Agent 的上下文档位、Pi 卸载、插件和「AI 处理」、API 配置、授权、钩子、部署；最小化浮条
 *
 * 和其他分片并行跑：每个分片自己起服务端、开浏览器，预置数据各自从头装（见 harness.mjs）。
 * 总入口 scripts/ui-check.mjs 并行跑全部分片并汇总。
 */
import { runRealShard } from './harness.mjs'
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { seedDemo } from './seed/load.mjs'

/**
 * Pi 自己的配置和已装的插件（设置 · Agent 的 Pi 页读它们）：装着一个带版本的 npm 包和一个 git 包，
 * 「最多重试几次」改成了 5，自带扩展 llama.cpp 关着。包目录里放着现在这版和下一版（假 CLI 的 pi update 会换上去）
 */
function seedPi(home) {
  const put = (rel, value) => {
    const file = path.join(home, '.pi/agent', rel)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2))
  }
  put('settings.json', {
    packages: ['npm:cc-safety-net@2.7.1', 'git:github.com/example/pi-review@v1'],
    retry: { maxRetries: 5 },
    extensions: ['-builtin:llama.cpp'],
  })
  const pkg = 'npm/node_modules/cc-safety-net'
  const manifest = (version) => ({
    name: 'cc-safety-net',
    version,
    pi: { extensions: ['./extensions'], skills: ['./skills'] },
  })
  const older = '## 2.7.1\n\n- 修复 Windows 路径里的反斜杠被当成转义\n\n## 2.7.0\n\n- 新增对 `rm -rf ~` 的拦截\n'
  put(`${pkg}/package.json`, manifest('2.7.1'))
  put(`${pkg}/CHANGELOG.md`, `# 更新说明\n\n${older}`)
  put(`${pkg}/.fake-next/package.json`, manifest('2.8.0'))
  put(
    `${pkg}/.fake-next/CHANGELOG.md`,
    `# 更新说明\n\n## 2.8.0\n\n- 拦截 \`git clean -fdx\`\n- 读 \`.env.local\` 也算读机密文件\n\n${older}`,
  )
}

/**
 * 面板外面的东西，都放在这次检查的临时用户目录里：
 * - 插件市场的缓存（面板一小时内不重新问 npm，界面检查不联网）
 * - Codex 自己配的一个 API（config.toml 里的 openrouter），「API 配置」页会识别出来
 * - 假的 gh（排在 PATH 最前面），账号授权页的浏览器授权真的跑它
 */
function seedOutside(api) {
  const home = path.join(api.tmp, 'home')
  const items = JSON.parse(readFileSync(path.join(import.meta.dirname, 'seed/pi-gallery.json'), 'utf8'))
  const cache = path.join(api.dataDir, 'cache/cli-gallery')
  mkdirSync(cache, { recursive: true })
  writeFileSync(path.join(cache, 'pi.json'), JSON.stringify({ at: new Date().toISOString(), items }))
  mkdirSync(path.join(home, '.codex'), { recursive: true })
  writeFileSync(
    path.join(home, '.codex/config.toml'),
    '[model_providers.openrouter]\nname = "openrouter"\nbase_url = "https://openrouter.ai/api/v1"\nexperimental_bearer_token = "sk-xxxx"\n',
  )
  copyFileSync(path.join(api.root, 'scripts/fake-cli/fake-gh.mjs'), path.join(api.binDir, 'gh'))
  chmodSync(path.join(api.binDir, 'gh'), 0o755)
}

await runRealShard(import.meta.filename, async ({ base, page, check, errors, settle, shotOf, api }) => {
  await seedDemo(api)
  seedPi(path.join(api.tmp, 'home'))
  seedOutside(api)
  // 「我的钩子」里先有一条：改锁文件时拒绝
  await api.call('POST', '/hooks', {
    name: '锁文件不要手改',
    description: '改 package-lock.json 这类锁文件时拒绝，让它用包管理器的命令',
    event: 'tool.before',
    match: { tool: 'edit', path: '**/*-lock.json', command: '' },
    action: {
      type: 'command',
      script:
        "let raw = ''\nprocess.stdin.on('data', (c) => (raw += c)).on('end', () => {\n  process.stdout.write(JSON.stringify({ deny: true, reason: '锁文件不要手改：用 npm install 更新' }))\n})\n",
    },
    enabled: true,
  })
  const p = await page({ width: 1440, height: 900 })
  // 已装插件在 npm 上的最新版本要联网问 npm：界面检查不联网，这一个接口在页面这头给固定的回答
  await p.route('**/api/clis/pi/packages/latest', (route) => route.fulfill({ json: { 'cc-safety-net': '2.8.0' } }))
  await p.goto(base)
  await p.getByRole('button', { name: '设置' }).first().click()
  await p.getByRole('button', { name: 'Agent', exact: true }).first().click()
  // 侧栏导航和分组标题都叫「添加其他 Agent」：定位要看正文那个标题，不看导航项
  await p.getByRole('heading', { name: '添加其他 Agent', exact: true }).first().scrollIntoViewIfNeeded()
  await check(p, '设置-CLI', ['添加其他 Agent', 'Pi'])
  // 三档模型的上下文、最大输出：默认按模型自动填，手动改了能恢复自动；Codex 不接受最大输出
  await p.getByRole('dialog').getByText('Claude Code', { exact: true }).first().click()
  // 严格隔离（ADR 0104 四期）：Claude Code 才有的开关，默认关；打开、关上都记得住
  const strict = p.getByRole('dialog').getByRole('switch', { name: /严格隔离/ })
  await strict.scrollIntoViewIfNeeded()
  if ((await strict.getAttribute('aria-checked')) !== 'false') errors.push('设置-CLI-严格隔离：默认应该是关的')
  await strict.click()
  await check(p, '设置-CLI-严格隔离', ['严格隔离', '不读你在 Claude Code 里的个人设置'])
  if ((await strict.getAttribute('aria-checked')) !== 'true') errors.push('设置-CLI-严格隔离：点了没打开')
  await strict.click()
  if ((await strict.getAttribute('aria-checked')) !== 'false') errors.push('设置-CLI-严格隔离：再点没关上')
  // 上下文和最大输出默认收在折叠里，点开第一档才看得到输入框
  await p
    .getByRole('dialog')
    .getByRole('button', { name: /^上下文/ })
    .first()
    .click()
  const ctx = p.getByRole('dialog').getByLabel('上下文', { exact: true }).first()
  await ctx.scrollIntoViewIfNeeded()
  await ctx.fill('500k')
  await ctx.press('Enter')
  await check(p, '设置-CLI-三档上下文', ['三档模型'])
  // 输入框里直接用灰字显示按模型估出来的值，不再带「自动 ·」
  if (!(await p.getByRole('dialog').getByPlaceholder('128K').count()))
    errors.push('设置-CLI-三档上下文：最大输出没有按模型自动填')
  if ((await ctx.inputValue()) !== '500K')
    errors.push(`设置-CLI-三档上下文：手填的值显示成了「${await ctx.inputValue()}」`)
  await p.getByRole('dialog').getByRole('button', { name: '恢复自动' }).first().click()
  // 清空要等设置保存、重新渲染；CI 的机器慢，立刻读会读到旧值
  for (let i = 0; i < 30 && (await ctx.inputValue()) !== ''; i++) await p.waitForTimeout(100)
  if ((await ctx.inputValue()) !== '') errors.push('设置-CLI-三档上下文：恢复自动后没有清空')
  // CLI 定义自带的默认环境变量：在「常用」里逐项列出（只显示中文名，变量名在问号里），改值后出现恢复默认，点一下回到定义值
  const toolSearch = p.getByRole('dialog').getByLabel('MCP 工具按需搜索 的值')
  await toolSearch.scrollIntoViewIfNeeded()
  if ((await toolSearch.inputValue()) !== 'false')
    errors.push(`设置-CLI-默认环境变量：定义里的值显示成了「${await toolSearch.inputValue()}」`)
  await toolSearch.fill('true')
  const resetDefault = p.getByRole('dialog').getByRole('button', { name: '恢复默认' }).first()
  await resetDefault.waitFor({ timeout: 5000 })
  await resetDefault.click()
  for (let i = 0; i < 30 && (await toolSearch.inputValue()) !== 'false'; i++) await p.waitForTimeout(100)
  if ((await toolSearch.inputValue()) !== 'false')
    errors.push(`设置-CLI-默认环境变量：恢复默认后没有回到定义值（${await toolSearch.inputValue()}）`)
  // 窗口 900 宽：左栏加二级列表占掉一半以上，内容不能被挤成一个字一行、环境变量的值不能看不见（二级列表改排到上面）
  await p.setViewportSize({ width: 900, height: 900 })
  await p.waitForTimeout(300)
  // 量文字自己占的框：挤到最窄时元素的宽度是 0，按元素量会漏掉
  const squeezed = await p.getByRole('dialog').evaluate((d) => {
    const texts = document.createTreeWalker(d, NodeFilter.SHOW_TEXT)
    const range = document.createRange()
    const out = []
    while (texts.nextNode()) {
      const text = texts.currentNode.textContent.trim()
      if (text.length < 4) continue
      range.selectNodeContents(texts.currentNode)
      const r = range.getBoundingClientRect()
      if (r.width > 0 && r.width < 24 && r.height > 60) out.push(text.slice(0, 12))
    }
    return out
  })
  if (squeezed.length) errors.push(`设置-CLI-窄窗口：这些字挤成了一字一行：${squeezed.slice(0, 5).join('、')}`)
  const envBox = await toolSearch.boundingBox()
  if (!envBox || envBox.width < 80) errors.push(`设置-CLI-窄窗口：环境变量的输入框只有 ${envBox?.width} 宽，看不到值`)
  await check(p, '设置-CLI-窄窗口', ['Claude Code'])
  await p.setViewportSize({ width: 1440, height: 900 })
  // 自由编辑区逐字输入默认键：输入过程中不能移走整行或把后面的字接到上一行，失焦后才并到上面的行
  const extraEnv = p.getByRole('dialog').getByLabel('Claude Code 环境变量')
  await extraEnv.scrollIntoViewIfNeeded()
  await extraEnv.focus()
  await extraEnv.press('End')
  await extraEnv.press('Enter')
  await extraEnv.pressSequentially('ENABLE_TOOL_SEARCH=true', { delay: 10 })
  if ((await toolSearch.inputValue()) !== 'true')
    errors.push(`设置-CLI-默认环境变量：逐字输入后没有同步到上面的行（${await toolSearch.inputValue()}）`)
  if (!(await extraEnv.inputValue()).includes('ENABLE_TOOL_SEARCH=true'))
    errors.push('设置-CLI-默认环境变量：逐字输入时整行被移走或接到了上一行')
  await extraEnv.blur()
  for (let i = 0; i < 30 && (await extraEnv.inputValue()).includes('ENABLE_TOOL_SEARCH'); i++)
    await p.waitForTimeout(100)
  if ((await extraEnv.inputValue()).includes('ENABLE_TOOL_SEARCH'))
    errors.push('设置-CLI-默认环境变量：失焦后默认键行还留在自由编辑区')
  if ((await toolSearch.inputValue()) !== 'true') errors.push('设置-CLI-默认环境变量：失焦后上面的行丢了输入的值')
  await resetDefault.click()
  for (let i = 0; i < 30 && (await toolSearch.inputValue()) !== 'false'; i++) await p.waitForTimeout(100)
  if ((await toolSearch.inputValue()) !== 'false')
    errors.push(`设置-CLI-默认环境变量：再次恢复默认后没有回到定义值（${await toolSearch.inputValue()}）`)
  await check(p, '设置-CLI-默认环境变量', [
    '默认环境变量',
    'MCP 工具按需搜索',
    '关闭自带的后台命令',
    '输出中断判定（毫秒）',
    '查找和搜索文件超时（秒）',
  ])
  await p.getByRole('dialog').getByText('Codex', { exact: true }).first().click()
  await p.getByText('没有设置最大输出的参数').first().scrollIntoViewIfNeeded()
  await check(p, '设置-CLI-Codex档位', ['没有设置最大输出的参数'])
  // Pi 已经装着（界面检查里各个 Agent 都是假 CLI）。报错的地方都有「AI 处理」：卸载会失败，点了在统一的弹窗里看 AI 的处理
  await p.getByRole('dialog').getByText('Pi', { exact: true }).first().click()
  // 装好后才有的：开关（离线运行默认开着）和插件。面板不自己做联网搜索，Pi 的联网靠插件：
  // 推荐列表第一个就是联网搜索，没装时有「安装」；装的是带版本号的（演示里的 cc-safety-net@x）也算装了推荐里的那一个
  const recommended = p.getByRole('list', { name: '推荐的插件' })
  await recommended.scrollIntoViewIfNeeded()
  await check(p, '设置-CLI-Pi插件', ['离线运行', '插件管理', 'npm:pi-web-access', '已安装'])
  if (!/联网搜索/.test((await recommended.getByRole('listitem').first().textContent()) ?? ''))
    errors.push('设置-CLI-Pi插件：推荐列表第一个不是联网搜索')
  if (await p.getByRole('switch', { name: 'Pi 联网搜索' }).count())
    errors.push('设置-CLI-Pi插件：面板自建的「联网搜索」开关还在')
  await recommended.getByRole('button', { name: '安装 联网搜索', exact: true }).click()
  await p
    .getByRole('list', { name: '已装的插件' })
    .getByText('npm:pi-web-access', { exact: true })
    .waitFor({ timeout: 5000 })
    .catch(() => errors.push('设置-CLI-Pi插件：点了推荐里的安装，已装列表里没有 npm:pi-web-access'))
  if (await recommended.getByRole('button', { name: '安装 联网搜索', exact: true }).count())
    errors.push('设置-CLI-Pi插件：装好后推荐里的联网搜索还显示「安装」')
  await check(p, '设置-CLI-Pi插件-装好联网搜索', ['Installed npm:pi-web-access'])
  // 已装列表显示版本，npm 上有新版本时标出来（ADR 0050）
  await check(p, '设置-CLI-Pi插件-版本', ['2.7.1 → 2.8.0 有新版本'])
  // 更新说明：点开看最近几版；更新后版本变了，自动展开这次新增的那一条（ADR 0050 第四期）
  const installedList = p.getByRole('list', { name: '已装的插件' })
  await installedList.getByRole('button', { name: 'npm:cc-safety-net@2.7.1 的更新说明' }).click()
  await check(p, '设置-CLI-Pi插件-更新说明', ['修复 Windows 路径里的反斜杠'])
  await installedList.getByRole('button', { name: '更新 npm:cc-safety-net@2.7.1' }).click()
  await installedList
    .getByText('从 2.7.1 更新后新增的：')
    .waitFor({ timeout: 5000 })
    .catch(() => errors.push('设置-CLI-Pi插件：更新后没有展开这次新增的更新说明'))
  if (await installedList.getByText('修复 Windows 路径里的反斜杠').count())
    errors.push('设置-CLI-Pi插件：更新后的说明里还列着旧版本的条目')
  await check(p, '设置-CLI-Pi插件-更新后说明', ['拦截'])
  // 包里的资源开关、Pi 自带扩展的开关（ADR 0050 第四期）
  await installedList.getByRole('button', { name: /npm:cc-safety-net.* 的资源开关/ }).click()
  await check(p, '设置-CLI-Pi插件-资源开关', ['加载这个插件里的：', 'Skill'])
  const builtins = p.getByRole('list', { name: 'Pi 自带的扩展' })
  await builtins.scrollIntoViewIfNeeded()
  if (await builtins.getByRole('switch', { name: 'Pi 自带的 llama.cpp' }).isChecked())
    errors.push('设置-CLI-Pi自带扩展：演示里关着的 llama.cpp 显示成开着')
  await check(p, '设置-CLI-Pi自带扩展', ['MCP', '工具搜索', 'llama.cpp'])
  // 插件市场：按月下载排，和面板功能重复的写明，看不到源码的标出来；已装的不再给「安装」
  await p.getByRole('radio', { name: '浏览插件市场' }).click()
  const market = p.getByRole('list', { name: '插件市场' })
  await market.waitFor({ timeout: 5000 }).catch(() => errors.push('设置-CLI-Pi市场：点了「浏览插件市场」没有列表'))
  await check(p, '设置-CLI-Pi市场', ['pi-mcp-adapter', 'Pi 已经内置 MCP', '没有源码仓库链接'])
  if (!/pi-mcp-adapter/.test((await market.getByRole('listitem').first().textContent()) ?? ''))
    errors.push('设置-CLI-Pi市场：默认没有按月下载排（第一个不是 pi-mcp-adapter）')
  if (await market.getByRole('button', { name: '安装 pi-web-access', exact: true }).count())
    errors.push('设置-CLI-Pi市场：已装的 pi-web-access 还显示「安装」')
  await p.getByRole('radio', { name: '已安装和推荐' }).click()
  // Pi 自己 settings.json 里的设置：没改过的显示「跟随 Pi（默认值）」，改过的显示值（演示里最多重试改成了 5）
  await p.getByText('最多重试几次', { exact: true }).first().scrollIntoViewIfNeeded()
  await check(p, '设置-CLI-Pi自己的设置', ['Pi 自己的设置', '跟随 Pi（运行中保持）', '请求空闲超时'])
  // 面板会动这个 Agent 的哪些地方（ADR 0104）：从 CLI 定义算出来的例外清单。
  // Pi 的自定义 API 四期起经扩展带（模型表在面板目录里），models.json 只剩升级时清旧版本写的那份
  await check(p, '设置-CLI-面板会动哪些地方', ['面板会动它的哪些地方', '只清理', '~/.pi/agent/models.json'])
  if ((await p.getByRole('spinbutton', { name: 'Pi 最多重试几次' }).inputValue()) !== '5')
    errors.push('设置-CLI-Pi自己的设置：改过的「最多重试几次」没显示 5')
  await p.getByRole('button', { name: '卸载', exact: true }).first().click()
  await p.getByRole('dialog').last().getByRole('button', { name: '卸载', exact: true }).click()
  await p.getByText('卸载没有成功').first().waitFor({ timeout: 8000 })
  await check(p, '设置-CLI-卸载失败', ['卸载没有成功', 'AI 处理'])
  await p.getByRole('button', { name: 'AI 处理', exact: true }).first().click()
  // 在聊天里新建一个排查对话，显示在大窗口里；最小化成右下角的按钮，排查照常进行
  await p
    .getByRole('heading', { name: 'AI 排查：Pi：卸载没有成功' })
    .last()
    .waitFor({ timeout: 8000 })
    .catch(() => errors.push('AI 处理：没有新建排查对话'))
  await check(p, 'AI处理-对话', ['出了什么问题：Pi：卸载没有成功'])
  // 最小化成浮条（和「角色」页的 AI 优化共用同一个组件）：后面的设置流程里它一直在，最后统一验拖动和关闭
  await p.getByRole('button', { name: '最小化', exact: true }).last().click()
  await check(p, 'AI处理-最小化', ['AI 排查：Pi：卸载没有成功'])
  // 右下角的「Pi 卸载失败」错误提示正好盖在浮条位置上（都是底部右侧）：
  // 以后的截图和悬停判定都会被它挡住。sonner 默认几秒后自己消失，这里就等它走，不去点关闭
  // （关闭按钮的显隐由 web/src/index.css 控制，只有 error 类型显示，靠点击反而会卡住）
  await p
    .locator('[data-sonner-toast]')
    .first()
    .waitFor({ state: 'detached', timeout: 15000 })
    .catch(() => errors.push('浮条：错误提示一直不消失，会挡住浮条'))
  // 浮条的外观与悬停行为在这里就验一次：后面还有一大段设置流程，没跑到的断言不能当通过。
  // 关闭按钮用 opacity 隐起来，但隐藏时仍占屏幕位置、照样能点，所以用 computedStyle 的 opacity 判，
  // 不用 isVisible（opacity-0 也算 visible）；原生 title 测不到，改为断言浮条里没有 title 属性
  const dockCloseOf = (loc) => loc.locator('[data-dock="close"]')
  const dockOpacityOf = (loc) => loc.evaluate((el) => Number(getComputedStyle(el).opacity))
  /** 浮条右上角的关闭按钮：默认不可见、悬停才出现，且没把浮条撑大、没往浮条上挂原生 title */
  const checkDockClose = async (loc, tag, shot) => {
    await p.mouse.move(5, 5)
    await settle(p)
    if ((await dockOpacityOf(dockCloseOf(loc))) !== 0) errors.push(`${tag}：没悬停时关闭按钮也显示（应为 opacity 0）`)
    if (shot) await shotOf(p, loc, `${shot}-不悬停特写`)
    if (shot) await check(p, `${shot}-不悬停`)
    await loc.hover()
    await settle(p)
    if ((await dockOpacityOf(dockCloseOf(loc))) !== 1) errors.push(`${tag}：鼠标放到浮条上关闭按钮没出现`)
    if (shot) await shotOf(p, loc, `${shot}-悬停特写`)
    if (shot) await check(p, `${shot}-悬停`)
    const titles = await loc.locator('[title]').evaluateAll((els) => els.map((el) => el.getAttribute('title')))
    if (titles.length) errors.push(`${tag}：浮条上还有原生 title 提示：${titles.join('、')}`)
    // 那个看得见的小圆（按钮里的 span）才代表「视觉上的右上角」，光量热区矩形不够：
    // 热区永远贴着 top-0 right-0，小圆以后改成左下对齐也照样能过
    const bar = await loc.boundingBox()
    const dot = await dockCloseOf(loc).locator('span').first().boundingBox()
    if (!bar || !dot) errors.push(`${tag}：量不到关闭按钮小圆的位置`)
    else {
      const cx = dot.x + dot.width / 2 - bar.x
      const cy = dot.y + dot.height / 2 - bar.y
      // 落在浮条右上象限（右半边、上半边）：小圆被挑到右侧中部或左下都会报错。
      // 不用更严的三分之一：小圆中心实测 cy≈15px（内缩 5 + 半径 10），浮条 44px 的三分之一才 14.7px，会误报
      if (cx < bar.width / 2 || cy > bar.height / 2)
        errors.push(
          `${tag}：关闭按钮不在浮条右上角（小圆中心 ${Math.round(cx)},${Math.round(cy)}；浮条 ${Math.round(bar.width)}×${Math.round(bar.height)}）`,
        )
    }
  }
  await settle(p)
  await checkDockClose(p.getByRole('group', { name: 'AI 排查：Pi：卸载没有成功', exact: true }), '浮条', 'AI处理-浮条')
  // API 配置：识别到各个 CLI 自己配的 API，确认后存进列表
  await p.getByRole('button', { name: 'API 配置', exact: true }).first().click()
  await check(p, '设置-API-识别', ['在本机 Agent 的配置里识别到 1 个 API', 'Codex · openrouter'])
  await p.getByRole('button', { name: '存到 API 配置' }).first().click()
  await check(p, '设置-API-已存', ['已在列表中', '一键更新', '映射模型'])
  // 授权：检测外部 CLI，在面板里完成浏览器授权（演示里模拟），退出后回到未授权
  await p.getByRole('button', { name: '账号授权', exact: true }).first().click()
  await check(p, '设置-授权', ['GitHub CLI', '浏览器授权', '用 Token 授权'])
  await p.getByRole('button', { name: '浏览器授权' }).first().click()
  await p
    .getByText('一次性授权码')
    .first()
    .waitFor({ timeout: 8000 })
    .catch(() => errors.push('授权：没有显示一次性授权码'))
  await check(p, '设置-授权-进行中', ['等待浏览器完成授权', 'ABCD-1234', '取消授权'])
  await p
    .getByText('已授权', { exact: true })
    .first()
    .waitFor({ timeout: 10000 })
    .catch(() => errors.push('授权：浏览器授权没有完成'))
  await check(p, '设置-授权-完成', ['已授权', 'demo-user'])
  await p.getByRole('button', { name: '退出登录' }).first().click()
  await p.getByRole('dialog').getByRole('button', { name: '退出登录' }).click()
  await p
    .getByRole('button', { name: '浏览器授权' })
    .first()
    .waitFor({ timeout: 5000 })
    .catch(() => errors.push('授权：退出后没有回到未授权'))
  await check(p, '设置-授权-已退出', ['未授权', '浏览器授权'])
  // 钩子（ADR 0049 第二期）：内置钩子能开关，我的钩子能新建、让 AI 创建；新建弹窗里有范围、脚本、试跑
  await p.getByRole('button', { name: '钩子', exact: true }).first().click()
  await check(p, '设置-钩子', [
    '内置钩子',
    '没做完不收尾',
    '只读身份守卫',
    '推送授权守卫',
    '危险命令守卫',
    '内置钩子的开关',
    '原地打转提醒',
    '改代码时检查代码风格',
    '各 CLI 的事件',
    '我的钩子',
    '锁文件不要手改',
    '最近触发',
  ])
  // 改代码时的风格检查：精简档也开，能单独关掉再打开
  {
    const style = p.getByRole('switch', { name: '改代码时检查代码风格' })
    await style.scrollIntoViewIfNeeded()
    await check(p, '设置-钩子-风格检查', ['改代码时检查代码风格', '---@field'])
    if ((await style.getAttribute('aria-checked')) !== 'true') errors.push('设置-钩子-风格检查：默认应开着')
    // 开关要等设置存下去才变：按状态等，不立刻读
    const turned = (checked) =>
      p.getByRole('switch', { name: '改代码时检查代码风格', checked }).waitFor({ timeout: 5000 })
    await style.click()
    await turned(false).catch(() => errors.push('设置-钩子-风格检查：点了没关上'))
    await style.click()
    await turned(true).catch(() => errors.push('设置-钩子-风格检查：再点没打开'))
  }
  // 档位（借鉴 ECC）：选「严格」后两个新守卫跟着打开，回到「标准」又关上，不留逐个改过的开关
  {
    const tiers = p.getByRole('radiogroup', { name: '档位' })
    const guard = p.getByRole('switch', { name: '不许改检查配置' })
    if ((await guard.getAttribute('aria-checked')) !== 'false')
      errors.push('设置-钩子-档位：标准档下「不许改检查配置」应关着')
    await tiers.getByRole('radio', { name: '严格' }).click()
    await p
      .waitForFunction(
        () =>
          document.querySelector('[role="switch"][aria-label="不许改检查配置"]')?.getAttribute('aria-checked') ===
          'true',
        null,
        { timeout: 5000 },
      )
      .catch(() => errors.push('设置-钩子-档位：选了严格，「不许改检查配置」没打开'))
    await check(p, '设置-钩子-档位', ['档位', '精简', '标准', '严格', '改之前先看过', '不许改检查配置'])
    await tiers.getByRole('radio', { name: '标准' }).click()
    await p
      .waitForFunction(
        () =>
          document.querySelector('[role="switch"][aria-label="不许改检查配置"]')?.getAttribute('aria-checked') ===
          'false',
        null,
        { timeout: 5000 },
      )
      .catch(() => errors.push('设置-钩子-档位：回到标准，「不许改检查配置」没关上'))
  }
  // 第四期：内置钩子的参数（一行一项）
  await p.getByRole('button', { name: '参数', exact: true }).nth(1).click()
  await check(p, '设置-钩子-参数', ['「危险命令守卫」的参数', '另外拦下的命令'])
  await p.getByRole('dialog').getByRole('button', { name: '取消' }).click()
  const mine = p.locator('[data-setting-group="我的钩子"]')
  await mine.getByRole('button', { name: '新建钩子' }).click()
  await check(p, '设置-钩子-新建', ['新建钩子', '哪些 CLI', 'Node 脚本', '试跑'])
  await p.getByRole('dialog').getByRole('button', { name: '取消' }).click()
  await mine.getByRole('button', { name: 'AI 创建' }).click()
  await check(p, '设置-钩子-AI创建', ['用 AI 创建钩子', '只读的评审角色不许跑 git commit'])
  await p.keyboard.press('Escape')
  // 通知渠道、AI 辅助 2026-12-11 删掉了：设置左栏不该再有
  for (const name of ['通知渠道', 'AI 辅助'])
    if (await p.getByRole('dialog').getByRole('button', { name, exact: true }).count())
      errors.push(`设置：左栏还有「${name}」`)
  // 回到 CLI 的默认 CLI 页（部署在它下面）
  await p.getByRole('button', { name: 'Agent', exact: true }).first().click()
  await p.getByRole('dialog').getByText('默认 Agent', { exact: true }).first().click()
  // 模型目录：全部模型按厂商列出、能筛选（联网检查新模型不在界面检查里点）
  await p.getByRole('textbox', { name: '筛选模型' }).fill('astra')
  await check(p, '设置-模型目录', ['全部模型', '检查新模型', 'GPT-6.2 Astra'])
  await p.getByRole('textbox', { name: '筛选模型' }).fill('')
  // 部署：全局说明默认在启动时带给 CLI、不写进 CLI 的目录；技能不再在这里部署（ADR 0100），页面上写明去哪装
  await p.getByRole('button', { name: '说明与技能', exact: true }).first().click()
  await check(p, '设置-部署', ['全局说明（AGENTS.md）', '交给哪些 Agent', '启动时带上', '技能不在这里部署'])
  if (await p.getByText('要部署的技能', { exact: false }).count()) errors.push('部署：不该再有「要部署的技能」')
  // 不再有「也写进 Agent 的全局文件」开关和「部署」按钮（ADR 0104）：只有保存，改了才能点
  if (await p.getByRole('switch', { name: '也写进 Agent 的全局文件' }).count())
    errors.push('部署：不该再有「也写进 Agent 的全局文件」开关')
  if (await p.getByRole('button', { name: '部署', exact: true }).count()) errors.push('部署：不该再有「部署」按钮')
  // 没写过就是空的，不预填内置约束（预填的点一下保存就存了一份，每个对话带两遍）
  const globalDoc = p.getByRole('textbox', { name: '全局说明' })
  if (await globalDoc.inputValue()) errors.push('部署：没写过全局说明时应该是空的')
  await globalDoc.fill('- 界面检查写的一行\n')
  await p.getByRole('button', { name: '保存', exact: true }).last().click()
  await p
    .getByText('已保存')
    .first()
    .waitFor({ timeout: 5000 })
    .catch(() => errors.push('部署：保存后没有提示'))
  await p.keyboard.press('Escape')
  // 最小化后的浮条：AI 处理、AI 优化和收起的对话用同一个组件——尺寸、圆角、层级、状态文字一致；
  // 屏幕任意时刻只留一个浮条（用户要求「同时只能存在一个最小化弹窗」）：新最小化的那个把前面的顶掉，
  // 被顶掉的只是不让位、不销毁，关掉当前这个它就自己回来；能按住拖动，松手后位置记进 localStorage，展开再最小化还在原处
  const dock = (name) => p.getByRole('group', { name, exact: true })
  const aiDock = dock('AI 排查：Pi：卸载没有成功')
  await aiDock.waitFor({ timeout: 5000 }).catch(() => errors.push('浮条：关掉设置后 AI 处理的浮条没了'))
  // 量计算后的样式：刚出现的浮条还在跑 pop-in（会缩放），getBoundingClientRect 会偏小 1px
  const dockLook = (loc) =>
    loc.evaluate((el) => {
      const s = getComputedStyle(el)
      return { h: s.height, radius: s.borderRadius, z: s.zIndex, font: s.fontSize }
    })
  await settle(p)
  // 互斥后两个浮条不会同时在屏：形态一致性先量这一个、后面再量另一个来比
  const lookA = await dockLook(aiDock)
  // 模式切换是侧栏顶部的三段并排模式按钮：直接点那一个（radio 的可访问名称是完整说明）
  await p
    .getByRole('radio', { name: /^Agent 模式/ })
    .filter({ visible: true })
    .first()
    .click()
  // 角色页 2026-12-10 从图标栏收进设置：直接按地址打开
  await p.goto(base + '#/agents')
  // 「评审」要随内置工作流添加，这个分片里没有；用演示自带的角色。
  // 角色页分「高级 / 基本 / Chat」三页（分段只写短名），代码审查在基本角色里，先切过去
  await p.getByRole('radiogroup', { name: '角色层' }).getByRole('radio', { name: /^基本/ }).click()
  await p.getByText('代码审查', { exact: true }).first().click()
  // 角色详情头部只留「对话」，AI 优化收在「⋯」菜单里
  await p.locator('main header').getByRole('button', { name: '更多操作', exact: true }).click()
  await p.getByRole('menuitem', { name: 'AI 优化' }).click()
  await p.getByRole('button', { name: '最小化', exact: true }).last().click()
  const assistDock = dock('用 AI 优化「代码审查」')
  await assistDock.waitFor({ timeout: 5000 }).catch(() => errors.push('浮条：AI 优化最小化后没有浮条'))
  // 只留一个：新最小化的把 AI 处理那个顶掉（它是「收起」不是「关掉」，之后还会回来）
  await aiDock
    .waitFor({ state: 'detached', timeout: 5000 })
    .catch(() => errors.push('浮条：同时出现了两个浮条（AI 处理那个没让位）'))
  if (await dock('AI 排查：Pi：卸载没有成功').count()) errors.push('浮条：屏幕上同时有两个浮条')
  // 等 pop-in 动画跑完再量位置：动画中 rect 会缩着、往上偏 8px
  await settle(p)
  const lookB = await dockLook(assistDock)
  if (lookA.h !== lookB.h || lookA.radius !== lookB.radius || lookA.z !== lookB.z || lookA.font !== lookB.font)
    errors.push(`浮条：两个窗口的最小化形态不一致（${JSON.stringify(lookA)} / ${JSON.stringify(lookB)}）`)
  // 只剩一个浮条，不需要再错开位置：没拖过就贴右下的默认位置
  const boxB = await assistDock.boundingBox()
  const viewport = await p.evaluate(() => ({ w: innerWidth, h: innerHeight }))
  if (boxB && (viewport.w - (boxB.x + boxB.width) > 40 || viewport.h - (boxB.y + boxB.height) > 40))
    errors.push(
      `浮条：只剩一个时没有贴右下角（右 ${Math.round(viewport.w - (boxB.x + boxB.width))}px、下 ${Math.round(viewport.h - (boxB.y + boxB.height))}px）`,
    )
  await check(p, 'AI处理-浮条只留一个')
  await checkDockClose(assistDock, '浮条')
  // 按住拖动：位置跟着指针走，拖动不会被当成点击把窗口展开
  const from = await assistDock.boundingBox()
  await p.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await p.mouse.down()
  await p.mouse.move(from.x + from.width / 2 - 240, from.y + from.height / 2 - 180, { steps: 10 })
  await p.mouse.up()
  const to = await assistDock.boundingBox()
  if (Math.abs(to.x - (from.x - 240)) > 2 || Math.abs(to.y - (from.y - 180)) > 2)
    errors.push(
      `浮条：拖动后没有跟着走（${Math.round(from.x)},${Math.round(from.y)} → ${Math.round(to.x)},${Math.round(to.y)}）`,
    )
  if (!(await assistDock.isVisible())) errors.push('浮条：拖动被当成了点击，浮条展开后不见了')
  const savedPos = await p.evaluate(() => JSON.parse(localStorage.getItem('minimized-chat-pos') ?? '{}'))
  if (!savedPos.assist) errors.push('浮条：拖动后的位置没有记进 localStorage')
  // 展开再最小化：回到拖到的位置，不是默认的右下角
  await assistDock.getByRole('button', { name: '展开', exact: true }).click()
  await p.getByRole('button', { name: '最小化', exact: true }).last().click()
  await settle(p)
  const back = await assistDock.boundingBox()
  if (Math.abs(back.x - to.x) > 1 || Math.abs(back.y - to.y) > 1) errors.push('浮条：重新最小化后没回到记住的位置')
  await check(p, 'AI处理-浮条拖动')
  // 另一个窗口的关闭按钮同样是直接关（不再弹确认）；先关它再切页面，切走时它会隨页面卸载
  await assistDock.getByRole('button', { name: '关闭', exact: true }).click()
  await assistDock
    .waitFor({ state: 'detached', timeout: 5000 })
    .catch(() => errors.push('浮条：AI 优化点关闭后浮条还在'))
  // 被顶掉的那条只是让位：关掉当前这个，AI 处理的浮条自己回来（互斥不是把它关掉）
  await aiDock.waitFor({ timeout: 5000 }).catch(() => errors.push('浮条：关掉 AI 优化后，被顶掉的 AI 处理浮条没有回来'))
  await check(p, 'AI处理-浮条让位后回来')
  // 窗口和对话解耦：对话从聊天列表里删掉后，浮条不消失，标成「对话已关闭」，只有用户点关闭才关
  // 功能页上会话侧栏让开了，模式切换在图标栏里（竖排的三个图标）；会话页上是侧栏顶部的三段模式按钮
  await p
    .getByRole('radio', { name: /^Chat 模式/ })
    .filter({ visible: true })
    .first()
    .click()
  const fixRow = p.locator('[data-sidebar] button[title="AI 排查：Pi：卸载没有成功"]').first()
  await fixRow.waitFor({ timeout: 5000 }).catch(() => errors.push('浮条：侧栏里找不到排查对话'))
  await fixRow.click({ button: 'right' })
  await p.getByRole('menuitem', { name: '删除', exact: true }).click()
  await p.getByRole('dialog').getByRole('button', { name: '删除', exact: true }).click()
  await aiDock
    .getByText('对话已关闭')
    .waitFor({ timeout: 15000 })
    .catch(() => errors.push('浮条：对话删掉后浮条没显示「对话已关闭」'))
  await check(p, 'AI处理-对话关了浮条还在', ['对话已关闭'])
  await aiDock.getByRole('button', { name: '展开', exact: true }).click()
  await check(p, 'AI处理-对话已关闭', ['这个对话已经关闭了', '它已经从对话列表里删掉'])
  // 关闭按钮直接关：不再弹「关闭窗口会停止这次排查」的确认
  await p.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).last().click()
  await p
    .getByRole('dialog')
    .waitFor({ state: 'detached', timeout: 5000 })
    .catch(() => errors.push('浮条：点关闭后对话窗口没有关掉'))
  if (await p.getByText('停止 AI 排查？').count()) errors.push('浮条：点关闭还在弹确认框')
  await aiDock.waitFor({ state: 'detached', timeout: 5000 }).catch(() => errors.push('浮条：关掉窗口后浮条还在'))

  // 排查对话删掉后浮条去读它，接口回 404 是预期的（浮条据此显示「对话已关闭」），不当成页面出错
  for (let i = errors.length - 1; i >= 0; i--)
    if (/控制台错误.*404.*api\/tasks\/[\w-]+\?limit=1/.test(errors[i])) errors.splice(i, 1)
})
