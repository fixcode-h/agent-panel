/**
 * 界面检查分片：设置：常规、插件页、全局教训、字体、Markdown 样式、风格库、数据和内存曲线、用量统计；英文界面
 *
 * 和其他分片并行跑：每个分片自己起静态服务、开浏览器，演示数据各自从头生成（见 harness.mjs）。
 * 总入口 scripts/ui-check.mjs 并行跑全部分片并汇总。
 */
import { pickProject, runShard, stickyLeakProblems } from './harness.mjs'

await runShard(import.meta.filename, async ({ base, page, check, errors, settle, sendNew }) => {
  const p = await page({ width: 1440, height: 900 })
  await p.goto(base)
  await p.getByRole('button', { name: '设置' }).first().click()
  // 默认项断言当前真正默认的那一个（不写成「或」，默认再变时要红）：演示后端固定返回 win32 和
  // gitbash → wsl → powershell → cmd 的顺序，recommendedShell() 选 Git Bash，与跑检查的机器无关
  await check(p, '设置', ['常规', '内容宽度', '命令行 Shell', 'PowerShell（默认）', '子对话卡住时追问'])
  if (!(await p.getByLabel('子对话没有输出时自动询问（分钟）').count())) errors.push('设置：没有子对话自动询问的输入框')
  // 关于我与记忆（设计报告 Chat P1-4）：「关于我」能改、记忆能看能删能加（演示里有两条示例）
  await p.getByRole('button', { name: '关于我', exact: true }).click()
  await check(p, '设置-关于我与记忆', ['关于我', '叫我小王', '命令要能在 PowerShell 里跑', '2 条'])
  // 打开时内容不满一屏（滚不动）：小节导航要选第一个「关于我」，不能被「滚到底」误判成「记忆」（用户报的 Bug）
  const toc = p.getByRole('tablist', { name: '本页小节' })
  const aboutTab = toc.getByRole('tab', { name: '关于我' })
  // 没出现导航时只报一条，别让下一行的 getAttribute 再等 30 秒按超时中断分片
  const hasToc = await aboutTab.waitFor({ timeout: 5000 }).then(
    () => true,
    () => false,
  )
  if (!hasToc) errors.push('设置-关于我与记忆：没有出现「本页小节」导航')
  else {
    if ((await aboutTab.getAttribute('aria-selected')) !== 'true')
      errors.push('设置-关于我与记忆：打开时小节导航应该选中「关于我」')
    // 点「记忆」仍然点亮它（短页面滚不动，但点击选中要生效）
    await toc.getByRole('tab', { name: '记忆' }).click()
    if ((await toc.getByRole('tab', { name: '记忆' }).getAttribute('aria-selected')) !== 'true')
      errors.push('设置-关于我与记忆：点「记忆」后小节导航应该选中「记忆」')
  }
  await p.getByRole('button', { name: '删掉这条记忆' }).first().click()
  await p
    .getByText('1 条', { exact: true })
    .waitFor({ timeout: 5000 })
    .catch(() => errors.push('关于我与记忆：删掉一条后条数没变'))
  // 版本更新：自动检查默认关（用户要求），关着时不自动请求，只给「检查更新」引导
  await p.getByRole('button', { name: '版本更新', exact: true }).click()
  await check(p, '设置-版本更新', ['自动检查更新', '还没有检查过更新，点「检查更新」查看最新版本。'])
  if ((await p.getByRole('switch', { name: '自动检查更新' }).getAttribute('aria-checked')) !== 'false')
    errors.push('设置-版本更新：「自动检查更新」默认应该是关')
  // 插件页：只有一份卡片列表，分「已安装 / 可安装」；市场结果来自缓存（写着多久前更新），其他安装方式收进下拉
  await p.getByRole('button', { name: '插件', exact: true }).click()
  await check(p, '设置-插件', ['已安装', '可安装', '3 分钟前更新', '其他方式安装', '视频截帧'])
  if ((await p.locator('[data-market-plugin]').count()) !== 5)
    errors.push('设置-插件：可安装里应该列出演示市场的 4 个插件和 Archify 配方')
  // 官方包装配方（Archify）列在市场里，标「包装」，没有版本号
  const archify = p.locator('[data-market-plugin="archify"]')
  if (!(await archify.getByText('包装', { exact: true }).count()))
    errors.push('设置-插件：市场里的 Archify 没有标「包装」')
  await p.getByRole('button', { name: '其他方式安装' }).click()
  await check(p, '设置-插件-其他方式安装', ['从 GitHub 链接包装…', '上传压缩包（.zip）', '链接本机目录（开发）'])
  // 从 GitHub 链接包装（ADR 0068）：先让贴链接，不贴不能读取
  await p.locator('[data-wrap-open]').click()
  await check(p, '设置-插件-从GitHub包装', ['从 GitHub 包装插件', '分析时只下载、不运行任何代码'])
  if (await p.getByRole('button', { name: '读取' }).isEnabled())
    errors.push('设置-插件-从GitHub包装：没贴链接时「读取」应该不能点')
  await p.keyboard.press('Escape')
  await p.getByRole('button', { name: '常规', exact: true }).click()
  // 窗口矮到左栏要滚动时：吸顶的「设置」标题上方不能露出滚过去的分类（以前漏出半行「快捷键」）
  await p.setViewportSize({ width: 1440, height: 560 })
  errors.push(...(await stickyLeakProblems(p, '设置-矮窗口')))
  await p.setViewportSize({ width: 1440, height: 900 })
  // 额度用完或限流（Agent 模式扩展 1）：两项默认关；开了「换备用模型」才出现备用顺序，能加一项
  {
    const sw = p.getByRole('switch', { name: '额度用完或限流后换备用模型' })
    await sw.scrollIntoViewIfNeeded()
    if ((await sw.getAttribute('aria-checked')) !== 'false') errors.push('设置：「换备用模型」默认应该是关')
    await sw.click()
    const row = p.locator('[data-setting="备用顺序"]')
    await row.getByRole('button', { name: '加入' }).click()
    await row
      .getByRole('button', { name: '删除' })
      .waitFor({ timeout: 5000 })
      .catch(() => errors.push('设置：备用顺序加不进去'))
    await check(p, '设置-额度用完或限流', ['到点自动继续', '换备用模型', '备用顺序'])
    await sw.click()
  }
  // 「子对话默认也提问」这一项去掉了（用户 2026-10-31）：新父对话的「子对话也提问」固定默认开着
  if (await p.getByRole('switch', { name: '子对话默认也提问' }).count())
    errors.push('设置：「子对话默认也提问」已经去掉，不该再出现')
  // 设置搜索：Ctrl+F 聚焦，跨页搜到别的页的项；回车跳过去并定位到那一行；Esc 先清空搜索、不关弹窗
  {
    await p.keyboard.press('Control+f')
    const box = p.getByRole('textbox', { name: '搜索设置' })
    if (!(await box.evaluate((el) => el === document.activeElement))) errors.push('设置搜索：Ctrl+F 没有聚焦搜索框')
    await box.fill('保留')
    await check(p, '设置-搜索', ['搜索设置', '离开后保留'])
    // 「未读回复保留」已经去掉（用户 2026-11-02）：搜它不应该再出现这一项
    await box.fill('未读回复保留')
    if (await p.getByRole('option', { name: /未读回复保留/ }).count())
      errors.push('设置：「未读回复保留」已经去掉，不该再出现')
    // 问号里的详细说明也要能搜到：「续接」出现在「子对话完成后保留」的悬停说明里
    await box.fill('续接')
    await check(p, '设置-搜索-悬停说明', ['子对话完成后保留'])
    // 左栏改过名的页（2026-11-15 重新分组）：搜旧名也要找到新页
    await box.fill('Markdown 样式')
    await p
      .getByRole('option', { name: /正文排版/ })
      .first()
      .waitFor({ timeout: 5000 })
      .catch(() => errors.push('设置搜索：搜旧名「Markdown 样式」没有找到改名后的「正文排版」'))
    await box.fill('额外参数')
    await p.getByRole('option', { name: /额外参数/ }).waitFor({ timeout: 5000 })
    await box.press('Enter')
    await p
      .locator('[data-setting="额外参数"][data-setting-flash]')
      .waitFor({ timeout: 5000 })
      .catch(() => errors.push('设置搜索：回车后没有跳到「额外参数」那一行'))
    await box.fill('zzzz')
    await check(p, '设置-搜索-没有结果', ['没有找到「zzzz」相关的设置'])
    await box.press('Escape')
    if ((await box.inputValue()) !== '') errors.push('设置搜索：Esc 没有清空搜索框')
    if (!(await p.getByRole('dialog').count())) errors.push('设置搜索：搜索框里按 Esc 不该关掉设置弹窗')
  }
  // 「知识」：教训、经验两个页签，和项目设置的「知识」同一个页签条；全局教训也能搜、按标签分页
  await p.getByRole('button', { name: '知识', exact: true }).click()
  await check(p, '设置-知识-全局教训', ['改了提示词或界面文案', '加一条', '默认', '测试'])
  await p.getByPlaceholder('搜索规则、起因、文件或标签').fill('zzzz')
  await check(p, '设置-知识-全局教训-搜不到', ['这个页签里没有匹配的教训'])
  await p.getByPlaceholder('搜索规则、起因、文件或标签').fill('')
  await p.getByRole('tab', { name: '经验' }).click()
  await check(p, '设置-知识-经验', ['启用经验'])
  await p.getByRole('tab', { name: '教训' }).click()
  await check(p, '设置-知识-回到教训', ['改了提示词或界面文案'])
  // 语音朗读和语音输入分开：引擎、音色、语速、试听，下面列开源的 Kokoro 模型可以下载
  await p.getByRole('button', { name: '语音朗读', exact: true }).first().click()
  await check(p, '设置-语音朗读', ['朗读引擎', '语速', 'Kokoro v1.1 中文（int8）'])
  await p
    .getByRole('radio', { name: '本机模型' })
    .click()
    .catch(() => {})
  await check(p, '设置-语音朗读-本机模型', ['音色', '还没下载模型'])
  await p.getByRole('button', { name: '主题与字体', exact: true }).click()
  await check(p, '设置-外观', ['配色', 'Claude Code（默认）', 'Claude', '中性', 'Maple Mono NL', '字间距', '空格宽度'])
  // 换配色：html 上挂 data-palette，主按钮颜色跟着变；默认的「Claude Code」挂 code，只有「Claude」配色不挂属性
  await p.getByRole('radio', { name: '中性' }).click()
  if ((await p.evaluate(() => document.documentElement.dataset.palette)) !== 'neutral')
    errors.push('设置-外观：选「中性」后 html 上应该挂 data-palette="neutral"')
  await check(p, '设置-外观-中性配色')
  await p.getByRole('radio', { name: 'Claude', exact: true }).click()
  if ((await p.evaluate(() => document.documentElement.dataset.palette)) !== undefined)
    errors.push('设置-外观：选「Claude」配色后 html 上不应该再有 data-palette')
  await p.getByRole('radio', { name: 'Claude Code（默认）' }).click()
  if ((await p.evaluate(() => document.documentElement.dataset.palette)) !== 'code')
    errors.push('设置-外观：换回默认的「Claude Code」配色后 html 上应该挂 data-palette="code"')
  // Markdown 样式：顶部预览是真的 Markdown 组件；改一项立刻写进 #md-style，恢复默认后清空
  await p.getByRole('button', { name: '正文排版', exact: true }).click()
  await check(p, '设置-Markdown样式', ['H1 标题', '斑马纹', '自动换行', '字号', '短标尺长度', '短标尺粗细'])
  // H1 默认的短标尺：标题下三层底里，短条那层（第二层）有宽度，细线那层（第三层）有高度
  const h1Size = await p
    .locator('.chat-md h1')
    .filter({ visible: true })
    .first()
    .evaluate((el) => getComputedStyle(el).backgroundSize.split(','))
  if (parseFloat(h1Size[1] ?? '0') <= 0 || !(h1Size[2] ?? '').trim().endsWith('1px'))
    errors.push(`设置-Markdown样式：H1 默认应该画短标尺（短条加细线），实际 background-size 是 ${h1Size.join(',')}`)
  await p.getByRole('switch', { name: '表格斑马纹' }).click()
  if (!(await p.evaluate(() => document.getElementById('md-style')?.textContent ?? '')).includes('--md-table-zebra'))
    errors.push('设置-Markdown样式：打开斑马纹后 #md-style 里应该有 --md-table-zebra')
  await check(p, '设置-Markdown样式-斑马纹')
  // 回复里的表格（分析稿第 28、29 条）：悬停浮出复制 / 全屏，点表头排序，全屏用表格部件打开
  const mdTable = p.locator('.chat-md .md-table').filter({ visible: true }).first()
  // 设置页顶上有一条钉住的预览栏：先把表格滚到中间，免得表头躲在它下面点不到
  await mdTable.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await mdTable.locator('table').hover()
  await check(p, '设置-Markdown样式-表格工具条')
  if ((await mdTable.locator('.md-table-tools').evaluate((el) => getComputedStyle(el).opacity)) !== '1')
    errors.push('设置-Markdown样式：鼠标移到表格上时右上角的工具条应该浮出来')
  const firstCells = () => mdTable.locator('tbody tr td:nth-child(2)').allInnerTexts()
  await mdTable.locator('th', { hasText: '改动' }).click()
  const asc = await firstCells()
  await mdTable.locator('th', { hasText: '改动' }).click()
  const desc = await firstCells()
  if (asc.join() !== '+3,+8,+120' || desc.join() !== '+120,+8,+3')
    errors.push(`设置-Markdown样式：点「改动」表头应该按数字升序再降序，实际 ${asc.join()} / ${desc.join()}`)
  await check(p, '设置-Markdown样式-表格降序')
  await mdTable.locator('th', { hasText: '改动' }).click()
  await mdTable.locator('table').hover()
  await mdTable.locator('[data-table="copy"]').click()
  await check(p, '设置-Markdown样式-表格复制菜单', ['复制成 TSV', '复制成 Markdown'])
  await p.keyboard.press('Escape')
  await mdTable.locator('table').hover()
  await mdTable.locator('[data-table="full"]').click()
  await check(p, '设置-Markdown样式-表格全屏', ['3 行 · 3 列', 'Markdown.tsx'])
  await p.keyboard.press('Escape')
  // 长表限高：限到 2 行时表格在自己里面滚，表头钉在顶上
  await p.getByRole('slider', { name: '长表限高行数' }).fill('2')
  await p
    .waitForFunction(() => document.getElementById('md-style')?.textContent?.includes('--md-table-rows'), null, {
      timeout: 5000,
    })
    .catch(() => errors.push('设置-Markdown样式：改了长表限高后 #md-style 里应该有 --md-table-rows'))
  await mdTable.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await mdTable.locator('table').evaluate((el) => (el.scrollTop = 40))
  await check(p, '设置-Markdown样式-长表限高')
  const stuck = await mdTable.evaluate((el) => {
    const t = el.querySelector('table').getBoundingClientRect().top
    return Math.abs(el.querySelector('th').getBoundingClientRect().top - t) < 3
  })
  if (!stuck) errors.push('设置-Markdown样式：长表限高后往下滚，表头应该钉在表格顶上')
  const limited = await mdTable.locator('table').evaluate((el) => el.scrollHeight > el.clientHeight + 10)
  if (!limited) errors.push('设置-Markdown样式：长表限高 2 行后表格应该限高、在表格里滚动')
  await p.getByRole('button', { name: '全部恢复默认' }).click()
  await p.getByRole('dialog').getByRole('button', { name: '恢复默认', exact: true }).click()
  if (await p.evaluate(() => document.getElementById('md-style')?.textContent))
    errors.push('设置-Markdown样式：全部恢复默认后 #md-style 应该是空的')
  // Mermaid 图：默认「素净」风格，节点按种类标好（配色靠它）；切到类图、换成「柔彩」都按新设置重画
  const mmd = p.locator('.md-mermaid[data-done="1"]').first()
  await mmd.scrollIntoViewIfNeeded()
  await mmd
    .locator('svg [data-k]')
    .first()
    .waitFor({ timeout: 10000 })
    .catch(() => {})
  if ((await mmd.getAttribute('data-look')) !== 'soft')
    errors.push('设置-Markdown样式：Mermaid 图默认应该是「素净」风格')
  if (!(await mmd.locator('svg [data-k="pick"]').count()))
    errors.push('设置-Markdown样式：流程图的判断节点应该标成 data-k="pick"')
  await p.getByLabel('预览的图').getByText('类图', { exact: true }).click()
  await p.getByLabel('Mermaid 风格').getByText('柔彩', { exact: true }).click()
  await p
    .locator('.md-mermaid[data-look="tint"] svg.classDiagram [data-k="node"]')
    .first()
    .waitFor({ timeout: 10000 })
    .catch(() => errors.push('设置-Markdown样式：换成柔彩、切到类图后，类图方框应该按「柔彩」重画'))
  await check(p, '设置-Markdown样式-Mermaid类图柔彩')
  // 时序图：默认「步骤」样式，参与者按色相编号、每条消息一枚序号；换成「泳道」后重画、身后垫底色列
  await p.getByLabel('预览的图').getByText('时序图', { exact: true }).click()
  const seqBox = p.locator('.md-mermaid[data-seq="steps"]').first()
  await seqBox
    .locator('svg .sq-step')
    .first()
    .waitFor({ timeout: 10000 })
    .catch(() => errors.push('设置-Markdown样式：时序图默认应该是「步骤」样式、每条消息有序号'))
  if (!(await seqBox.locator('svg [data-et="participant"][data-p="2"]').count()))
    errors.push('设置-Markdown样式：时序图的参与者应该按从左到右编号着色')
  await check(p, '设置-Markdown样式-Mermaid时序图步骤')
  await p.getByLabel('时序图样式').getByText('泳道', { exact: true }).click()
  await p
    .locator('.md-mermaid[data-seq="lane"] svg .sq-lane')
    .first()
    .waitFor({ timeout: 10000 })
    .catch(() => errors.push('设置-Markdown样式：换成泳道后时序图应该按泳道重画'))
  await check(p, '设置-Markdown样式-Mermaid时序图泳道')
  await p.getByRole('button', { name: '全部恢复默认' }).click()
  await p.getByRole('dialog').getByRole('button', { name: '恢复默认', exact: true }).click()
  // 组件页：通用部件都画出来；页签可以关掉、关掉后回到第一个
  await p.getByRole('button', { name: '控件样式', exact: true }).click()
  await check(p, '设置-组件', ['StatusPill', 'TabBar · TabItem', 'RowShell', 'InlineChip', 'ReplyHeader'])
  // 调用栈样例：报告里、对话里各一份，各按自己的整体样式画（用户 2026-11-18 定：报告默认调试器，对话默认树线）
  {
    const looks = await p.evaluate(() => {
      const frame = (el) => (el ? getComputedStyle(el, '::before').content : '')
      const report = document.querySelector('[data-ct-scope="report"] .md-calltree .ct-row')
      const chat = [...document.querySelectorAll('.md-calltree .ct-row')].find((r) => !r.closest('[data-ct-scope]'))
      return { attr: document.documentElement.dataset.ctReport, report: frame(report), chat: frame(chat) }
    })
    if (looks.attr !== 'ide') errors.push(`设置-组件-调用栈：报告里的样式默认应该是调试器，实际 ${looks.attr}`)
    if (!/counter/.test(looks.report)) errors.push('设置-组件-调用栈：报告里那份没有按调试器样式画帧号')
    if (/counter/.test(looks.chat)) errors.push('设置-组件-调用栈：对话里那份默认应该是树线，不画帧号')
  }
  // 包装预览的样例：识别出的内容能勾选，按配方的写明配方文件
  await check(p, '设置-组件-插件包装', ['WrapPreviewBody', '识别出的内容', '按配方 wraps/tt-a1i__archify.json'])
  if ((await p.locator('[data-wrap-candidate]').count()) !== 3)
    errors.push('设置-组件-插件包装：样例应该有 3 行识别结果')
  const sample = p.getByRole('tablist', { name: '示例页签' })
  await sample.getByRole('tab', { name: /代码审查/ }).click()
  await sample.getByRole('button', { name: '关闭页签' }).first().click()
  if ((await sample.getByRole('tab').count()) !== 2) errors.push('设置-组件：关掉示例页签后应该剩 2 个页签')
  // 第二批通用部件：样例都在；图标开关用 aria-pressed 报状态，多选小块点一下要翻转
  await check(p, '设置-组件-新部件', ['IconButton', 'ChipGroup', 'Progress', 'Sheet', 'Canvas · on-canvas'])
  {
    const wrap = p.getByRole('button', { name: '自动换行' })
    await wrap.click()
    if ((await wrap.getAttribute('aria-pressed')) !== 'true')
      errors.push('设置-组件：点「自动换行」图标开关后应该是按下状态')
    const tue = p.getByRole('group', { name: '示例多选小块' }).getByRole('button', { name: '周二' })
    await tue.click()
    if ((await tue.getAttribute('aria-pressed')) !== 'true') errors.push('设置-组件：多选小块点「周二」后应该选中')
  }
  // 微调：总结卡默认直角；按钮的「微调」改字重立刻写进 #md-style，恢复本组后清空
  {
    const radius = await p
      .locator('.md-card')
      .first()
      .evaluate((el) => getComputedStyle(el).borderTopLeftRadius)
    if (radius !== '0px') errors.push(`设置-组件：总结卡默认应该是直角，实际圆角 ${radius}`)
    await p.getByRole('button', { name: '微调', exact: true }).first().click()
    await p.getByRole('radio', { name: '半粗' }).first().click()
    if (
      !(await p.evaluate(() => document.getElementById('md-style')?.textContent ?? '')).includes(
        '--c-button-weight:600',
      )
    )
      errors.push('设置-组件：按钮字重改成半粗后 #md-style 里应该有 --c-button-weight:600')
    await check(p, '设置-组件-微调', ['圆角', '字重', '恢复本组'])
    await p.getByRole('button', { name: '恢复本组' }).first().click()
    if (await p.evaluate(() => document.getElementById('md-style')?.textContent))
      errors.push('设置-组件：恢复本组后 #md-style 应该是空的')
  }
  // 下拉框搜索：选项多的下拉框打开就带搜索框，打字筛、回车选中；选项少的仍是原来的列表（没有搜索框）
  {
    const long = p.getByRole('combobox', { name: '示例长下拉框' })
    await long.scrollIntoViewIfNeeded()
    await long.click()
    const box = p.getByRole('textbox', { name: '搜索示例长下拉框' })
    if (
      !(await box.waitFor({ timeout: 3000 }).then(
        () => true,
        () => false,
      ))
    )
      errors.push('设置-组件：16 项的下拉框打开后应该有搜索框')
    else {
      await box.fill('play')
      // 只数这个下拉框自己的列表：页面上的风格选择样张也有常驻的选项行
      if ((await p.getByRole('listbox', { name: '示例长下拉框' }).getByRole('option').count()) !== 1)
        errors.push('设置-组件：下拉框搜「play」应该只剩 1 项')
      await check(p, '设置-组件-下拉框搜索', ['LogPlayerController'])
      await box.press('Enter')
      if (!(await long.textContent())?.includes('LogPlayerController'))
        errors.push('设置-组件：下拉框搜索后回车应该选中 LogPlayerController')
    }
    await p.getByRole('combobox', { name: '示例下拉框', exact: true }).first().click()
    await p.getByRole('option', { name: 'Codex' }).waitFor({ timeout: 3000 })
    if (await p.getByRole('textbox', { name: /^搜索/ }).count()) errors.push('设置-组件：3 项的下拉框不该带搜索框')
    await p.keyboard.press('Escape')
  }
  // 数据表格：样例自动认出 5 行表头；微调里改修饰行的颜色立刻写进 #md-style
  {
    const spec = p.getByText('SheetTable · SheetHeaderBar', { exact: true }).locator('xpath=../..')
    await spec.scrollIntoViewIfNeeded()
    await spec
      .getByText(/表头 5 行/)
      .waitFor({ timeout: 3000 })
      .catch(() => errors.push('设置-组件：数据表格样例没有认出 5 行表头'))
    await spec.getByRole('button', { name: '微调', exact: true }).click()
    await spec.getByRole('combobox', { name: '修饰行' }).click()
    await p.getByRole('option', { name: '红' }).click()
    if (
      !(await p.evaluate(() => document.getElementById('md-style')?.textContent ?? '')).includes(
        '--c-grid-modifier:var(--danger)',
      )
    )
      errors.push('设置-组件：修饰行改成红色后 #md-style 里应该有 --c-grid-modifier')
    await check(p, '设置-组件-数据表格', ['修饰行', '字段名行', '表头底色浓度'])
    await spec.getByRole('button', { name: '恢复本组' }).click()
  }
  // HTML 卡片 · 本轮产出（设计稿 6.6、6.7）：大卡片、小卡片、本轮产出都画出来；关掉缩略预览立刻写进 #md-style
  {
    const spec = p.getByText('HtmlCard · OutputsCard · OutputRow · UrlRow', { exact: true }).locator('xpath=../..')
    await spec.scrollIntoViewIfNeeded()
    if ((await spec.locator('[data-html-card]').count()) !== 4) errors.push('设置-组件：HTML 卡片样张应该有 4 张卡片')
    if (!(await spec.locator('[data-html-card][data-active]').count()))
      errors.push('设置-组件：HTML 卡片样张里应该有一张「右栏正在显示」')
    await spec.getByRole('button', { name: '微调', exact: true }).click()
    await spec.getByRole('switch', { name: '缩略预览' }).click()
    if (
      !(await p.evaluate(() => document.getElementById('md-style')?.textContent ?? '')).includes(
        '--c-htmlCard-preview:none',
      )
    )
      errors.push('设置-组件：关掉 HTML 卡片的缩略预览后 #md-style 里应该有 --c-htmlCard-preview:none')
    await check(p, '设置-组件-HTML卡片', ['本轮产出', '右栏正在显示', '预览高度', 'localhost:5173'])
    await spec.getByRole('button', { name: '恢复本组' }).click()
  }
  // 改动卡片（Bug模式子对话体验 第 3 节）：默认看这一轮，「默认显示」改成整个对话，样张马上跟着切
  {
    const spec = p.getByText('ChangesCard', { exact: true }).locator('xpath=../..')
    await spec.scrollIntoViewIfNeeded()
    if (!((await spec.textContent()) ?? '').includes('这一轮改了 3 个文件'))
      errors.push('设置-组件：改动卡片样张默认应该看这一轮')
    await spec.getByRole('button', { name: '微调', exact: true }).click()
    await spec.getByRole('radiogroup', { name: '默认显示' }).getByRole('radio', { name: '整个对话' }).click()
    if (!((await spec.textContent()) ?? '').includes('这个对话改了 9 个文件'))
      errors.push('设置-组件：改动卡片「默认显示」改成整个对话后样张应该跟着切')
    // 「一开始」改成展开：样张直接列出文件
    await spec.getByRole('radiogroup', { name: '一开始' }).getByRole('radio', { name: '展开' }).click()
    if (!((await spec.textContent()) ?? '').includes('store.test.ts'))
      errors.push('设置-组件：改动卡片「一开始」改成展开后样张应该列出文件')
    await check(p, '设置-组件-改动卡片', ['这个对话改了 9 个文件', '默认显示', '先列几个文件', '一开始'])
    await spec.getByRole('button', { name: '恢复本组' }).click()
  }
  // 实时输出（用户 2026-11-19）：思考和「正在写」工具入参下面写到哪了是同一个部件；关掉「显示写到哪了」只留那一行
  {
    const spec = p.getByText('LiveText · DraftRow', { exact: true }).locator('xpath=../..')
    await spec.scrollIntoViewIfNeeded()
    if (!((await spec.textContent()) ?? '').includes('symptom：加入购物车后'))
      errors.push('设置-组件：实时输出样张「正在写」下面应该显示写到哪了')
    await check(p, '设置-组件-实时输出', ['正在思考…', '正在写', 'hypotheses：'])
    await spec.getByRole('button', { name: '微调', exact: true }).click()
    await spec.getByRole('switch', { name: '「正在写」下面显示写到哪了' }).click()
    if (((await spec.textContent()) ?? '').includes('symptom：加入购物车后'))
      errors.push('设置-组件：关掉「显示写到哪了」后「正在写」下面不应该再有内容')
    await spec.getByRole('button', { name: '恢复本组' }).click()
  }
  await p.getByRole('button', { name: '风格库' }).click()
  await check(p, '设置-风格库', ['暗黑奇幻'])
  // 内存曲线：两路数据、采样间隔、AI 分析入口都在；右键往右拖能看更早的采样，再点回最新
  await p.getByRole('button', { name: '数据', exact: true }).click()
  await check(p, '设置-数据', ['内存', 'AI 分析', '每 30 秒采样一次', '最近一次采样'])
  // 缓存（ADR 0074）：每份一行、各几项；单独清空后那一行变 0 项且按钮变灰，全部清空后都是 0 项
  await check(p, '设置-数据-缓存', ['内存缓存', 'ue.class-tree', 'slash.commands', '全部清空'])
  {
    const row = p.getByText('ue.class-tree', { exact: true }).locator('xpath=..')
    await row.getByRole('button', { name: '清空' }).click()
    await p.getByText('已清空，下次用到时重算').first().waitFor()
    if (!(await row.getByRole('button', { name: '清空' }).isDisabled()))
      errors.push('设置-数据-缓存：清空一行之后这一行应该是 0 项、按钮变灰')
    await p.getByRole('button', { name: '全部清空' }).click()
    await p.getByText('已清空全部缓存，下次用到时重算').first().waitFor()
    const left = await p.getByText('slash.commands', { exact: true }).locator('xpath=..').textContent()
    if (!left?.includes('0 项')) errors.push(`设置-数据-缓存：全部清空后应该都是 0 项，实际「${left}」`)
  }
  // 清理：对话工作目录（回收站的那行不能清）、失效的独立分支、构建产物
  await check(p, '设置-数据-清理', [
    '对话工作目录',
    '共 316.0 MB',
    '抓网页快照',
    '占用较大',
    '调研过的一个旧对话',
    '回收站',
    // 记录已删、目录还在的孤儿目录：不列出来就永远清不掉
    '对话记录已删除',
    '已删除的对话',
    '独立分支',
    '清理失效的目录',
    '构建产物',
    '清理构建产物',
  ])
  const bigRow = p.getByText('抓网页快照').locator('xpath=..')
  if (
    await bigRow
      .getByRole('button', { name: '清理' })
      .isDisabled()
      .catch(() => true)
  )
    errors.push('设置-数据-清理：正常对话的工作目录应该能清理')
  // 回收站里的对话恢复后还要用这个目录，按钮要禁用（不只是不显示）
  const trashRow = p.getByText('调研过的一个旧对话').locator('xpath=..')
  if (
    !(await trashRow
      .getByRole('button', { name: '清理' })
      .isDisabled()
      .catch(() => false))
  )
    errors.push('设置-数据-清理：回收站里的对话不能清工作目录，按钮应该禁用')
  // 独立分支要手动点「检查占用」才开始扫（四 GB，不跟设置页每次打开一起算）
  if (!(await p.getByRole('button', { name: '检查占用' }).count()))
    errors.push('设置-数据-清理：独立分支没有「检查占用」入口')
  await p.getByRole('button', { name: '检查占用' }).click()
  await check(p, '设置-数据-清理-检查后', ['worktrees/agent-panel/demo-1', '可释放 210.0 MB'])
  const chart = p.getByRole('img', { name: '面板进程和子进程的内存曲线' })
  await chart.scrollIntoViewIfNeeded()
  const box = await chart.boundingBox()
  // 往右拖 = 想看更早（shared/memory.ts 的 panEndMs）：往左拖会被夹回最新，"回到最新" 就不该出现，先把这条钉住
  if (await p.getByRole('button', { name: '回到最新' }).count()) errors.push('设置-数据：还没拖动就出现了「回到最新」')
  await p.mouse.move(box.x + box.width * 0.2, box.y + box.height / 2)
  await p.mouse.down({ button: 'right' })
  await p.mouse.move(box.x + box.width * 0.8, box.y + box.height / 2, { steps: 8 })
  await p.mouse.up({ button: 'right' })
  await check(p, '设置-数据-拖动', ['回到最新'])
  await p.getByRole('button', { name: '回到最新' }).click()
  await p
    .getByRole('button', { name: '回到最新' })
    .waitFor({ state: 'detached', timeout: 3000 })
    .catch(() => {})
  if (await p.getByRole('button', { name: '回到最新' }).count()) errors.push('设置-数据：点了「回到最新」按钮还留着')

  // 用量统计：按天 / 按周 / 按月只显示当前一个区间，日历能选日期、有数据的日子带标记，
  // 费用列按计价模型折算，分时段定价的模型还能看到峰谷明细
  await p.getByRole('button', { name: '用量统计', exact: true }).click()
  await check(p, '设置-用量统计-按天', ['用量统计', '费用', '合计'])
  // 打开时焦点落在粒度选择器上，方向键直接能切
  if ((await p.evaluate(() => document.activeElement?.getAttribute('role'))) !== 'tab')
    errors.push('用量统计：打开时焦点没落在区段选择器上')
  // 计价模型是下拉框的 aria-label，页面上显示的是选中的模型名，所以按 role 查而不是按文本
  if (!(await p.getByRole('combobox', { name: '计价模型' }).count())) errors.push('用量统计：没有计价模型选择器')
  const usageRows = () => p.locator('section[aria-label="用量统计"] table tbody tr')
  const dayRows = await usageRows().count()
  if (dayRows > 1) errors.push(`用量统计：按天视图应该只显示一个区间，现在有 ${dayRows} 行`)
  if (!(await p.locator('[data-usage-tiers]').count())) errors.push('用量统计：分时段定价的模型没有显示峰谷明细')
  // 日历：能打开、有数据的日子有标记、能翻月
  await p.locator('[data-usage-period-trigger]').click()
  await p
    .locator('[data-usage-calendar]')
    .waitFor({ timeout: 5000 })
    .catch(() => errors.push('用量统计：点区间标签没有打开日历'))
  const markedDays = await p.locator('[data-usage-calendar] button[aria-label*="有数据"]').count()
  if (!markedDays) errors.push('用量统计：日历上没有标出有数据的日子')
  if (!(await p.getByLabel('上个月').count())) errors.push('用量统计：日历没有翻月按钮')
  await check(p, '设置-用量统计-日历')
  await p.keyboard.press('Escape')
  // 日历弹层有 60ms 退场动画，放完才卸载、把焦点还给区间按钮；退场途中马上再点开，新弹层会把焦点记成正在消失的那颗按钮，
  // 选完日子焦点落回 body，后面的 [ ] T 快捷键就收不到了
  await p.locator('[data-usage-calendar]').waitFor({ state: 'detached', timeout: 2000 })
  // 点一个有数据的历史日子：表格切到那一天
  await p.locator('[data-usage-period-trigger]').click()
  await p.locator('[data-usage-calendar]').waitFor({ timeout: 5000 })
  await p.locator('[data-usage-calendar] button[aria-label*="有数据"]').first().click()
  await check(p, '设置-用量统计-选中某天', ['合计', '费用'])
  const usageRange = () => p.locator('[data-usage-period-trigger]').innerText()
  /** 按了快捷键以后等区间标签变成想要的样子（最多 2 秒），再交给下面的断言判断 */
  const rangeBecomes = async (ok) => {
    for (let i = 0; i < 40 && !ok(await usageRange()); i++) await p.waitForTimeout(50)
  }
  const usageBody = await p.locator('section[aria-label="用量统计"]').innerText()
  if (!/\d+\.\d+M|\d+\.\d+K/.test(usageBody)) errors.push('用量统计：token 没有用 K/M 显示')
  // 快捷键：T 回到今天，[ ] 前后翻区间
  const pickedRange = await usageRange()
  await p.keyboard.press('t')
  await rangeBecomes((r) => r !== pickedRange)
  const todayRange = await usageRange()
  // 已经在今天（当前区间）时不应该出现重置按钮
  const resetBtn = p.getByRole('button', { name: '重置', exact: true })
  if (await resetBtn.count()) errors.push('用量统计：已经在今天时还有重置按钮')
  await p.keyboard.press('[')
  await rangeBecomes((r) => r !== todayRange)
  if ((await usageRange()) === todayRange) errors.push('用量统计：按 [ 没有切到上一个区间')
  // 手动翻了区间：出现重置按钮，点它回到今天，按钮跟着消失
  if (!(await resetBtn.count())) errors.push('用量统计：翻到别的区间后没有出现重置按钮')
  else {
    await check(p, '设置-用量统计-重置按钮')
    await resetBtn.click()
    await rangeBecomes((r) => r === todayRange)
    if ((await usageRange()) !== todayRange) errors.push('用量统计：点重置没回到今天')
    if (await resetBtn.count()) errors.push('用量统计：点重置回到今天后重置按钮还留着')
  }
  await p.keyboard.press('[')
  await rangeBecomes((r) => r !== todayRange)
  await p.keyboard.press(']')
  await rangeBecomes((r) => r === todayRange)
  if ((await usageRange()) !== todayRange) errors.push('用量统计：按 ] 没有回到下一个区间')
  // Esc 只关日历，不关设置
  await p.locator('[data-usage-period-trigger]').click()
  await p.locator('[data-usage-calendar]').waitFor({ timeout: 5000 })
  await p.keyboard.press('Escape')
  await p
    .locator('[data-usage-calendar]')
    .waitFor({ state: 'detached', timeout: 3000 })
    .catch(() => {})
  if (await p.locator('[data-usage-calendar]').count()) errors.push('用量统计：Esc 没有关掉日历')
  if (!(await p.getByRole('dialog').isVisible())) errors.push('用量统计：Esc 把设置也关掉了')
  // 周 / 月：同样只显示一个区间，标签跟着粒度变；切粒度直接落在当前区间
  const nowDate = new Date()
  // 本周从周一起算，和 shared/usage.ts 的 periodStart 一致
  const monday = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() - ((nowDate.getDay() + 6) % 7))
  const monthDay = (d) => `${d.getMonth() + 1}月${d.getDate()}日`
  await p.getByRole('tab', { name: '按周', exact: true }).click()
  await rangeBecomes((r) => /第 \d+ 周/.test(r))
  const weekLabel = await p.locator('[data-usage-period-trigger]').innerText()
  if (!/第 \d+ 周/.test(weekLabel)) errors.push(`用量统计：按周的标签不是一周（${weekLabel}）`)
  if (!weekLabel.includes(monthDay(monday))) errors.push(`用量统计：切到按周没有落到本周（${weekLabel}）`)
  if (await resetBtn.count()) errors.push('用量统计：切到本周后还有重置按钮')
  if ((await usageRows().count()) > 7) errors.push('用量统计：按周视图超过了一周的天数')
  await check(p, '设置-用量统计-按周')
  await p.getByRole('tab', { name: '按月', exact: true }).click()
  await rangeBecomes((r) => /\d{4}年\d+月/.test(r))
  const monthLabel = await p.locator('[data-usage-period-trigger]').innerText()
  if (!/\d{4}年\d+月/.test(monthLabel)) errors.push(`用量统计：按月的标签不是一个月（${monthLabel}）`)
  if (!monthLabel.includes(`${nowDate.getFullYear()}年${nowDate.getMonth() + 1}月`))
    errors.push(`用量统计：切到按月没有落到本月（${monthLabel}）`)
  if (await resetBtn.count()) errors.push('用量统计：切到本月后还有重置按钮')
  await check(p, '设置-用量统计-按月')
  // 换计价模型：合计和峰谷明细跟着换，单价表按新模型走
  await p.getByRole('combobox', { name: '计价模型' }).click()
  await p.getByRole('option', { name: 'DeepSeek V4 Pro' }).click()
  await check(p, '设置-用量统计-计价模型', ['DeepSeek V4 Pro'])
  // 下拉框要能完整显示模型名：截断成「DeepSeek V4 P…」也算没排整齐
  const clipped = await p
    .getByRole('combobox', { name: '计价模型' })
    .evaluate((el) => el.scrollWidth > el.clientWidth + 1)
  if (clipped) errors.push('用量统计：计价模型下拉的文字被截断了')
  if (!(await p.locator('[data-usage-tiers]').count())) errors.push('用量统计：换计价模型后峰谷明细没了')
  // 换回默认模型，后面的检查不受影响
  await p.getByRole('combobox', { name: '计价模型' }).click()
  await p.getByRole('option', { name: 'DeepSeek Flash' }).click()
  // 分组：按项目 / 按对话，表格列跟着变、合计仍在，时间区间选择器隐藏
  const groupSwitch = p.getByRole('radiogroup', { name: '分组' })
  await groupSwitch.waitFor({ timeout: 3000 }).catch(() => errors.push('用量统计：没有分组切换'))
  const usageTable = p.locator('section[aria-label="用量统计"] table')
  const waitUsageRows = async () => {
    for (let i = 0; i < 60 && (await usageTable.locator('tbody tr').count()) === 0; i++) await p.waitForTimeout(100)
  }
  if (await groupSwitch.count()) {
    await groupSwitch.getByRole('radio', { name: '按项目' }).click()
    await waitUsageRows()
    if (await p.locator('[data-usage-period-trigger]').count())
      errors.push('用量统计：按项目分组时还显示时间区间选择器')
    const projectHead = await usageTable
      .locator('thead')
      .innerText()
      .catch(() => '')
    if (!projectHead.includes('项目')) errors.push(`用量统计：按项目分组的表头不是项目（${projectHead.slice(0, 40)}）`)
    if (projectHead.includes('时间')) errors.push('用量统计：按项目分组时还有时间列')
    if ((await usageTable.locator('tbody tr').count()) === 0) errors.push('用量统计：按项目分组没有行')
    await check(p, '设置-用量统计-按项目', ['合计', '费用', '按项目'])

    await groupSwitch.getByRole('radio', { name: '按对话' }).click()
    await waitUsageRows()
    const taskHead = await usageTable
      .locator('thead')
      .innerText()
      .catch(() => '')
    if (!taskHead.includes('对话')) errors.push(`用量统计：按对话分组的表头不是对话（${taskHead.slice(0, 40)}）`)
    if ((await usageTable.locator('tbody tr').count()) === 0) errors.push('用量统计：按对话分组没有行')
    await check(p, '设置-用量统计-按对话', ['合计', '费用', '按对话'])

    // 切回按时间：粒度选择器和区间选择器都回来，落到当前区间
    await groupSwitch.getByRole('radio', { name: '按时间' }).click()
    await p
      .getByRole('tab', { name: '按天', exact: true })
      .waitFor({ timeout: 5000 })
      .catch(() => errors.push('用量统计：切回按时间后没有粒度选择器'))
    await p
      .locator('[data-usage-period-trigger]')
      .waitFor({ timeout: 3000 })
      .catch(() => errors.push('用量统计：切回按时间后没有时间区间'))
  }
  await settle(p)
  await p.keyboard.press('Escape')
  // 分片前面几步里 Esc 先关的是刚用过的浮层（下拉、日历），设置弹窗不一定跟着关：显式点关闭，
  // 否则遮罩盖着侧栏，下面的点击会一直等
  const settingsDialog = p.getByRole('dialog')
  const closeSettings = async () => {
    // 上面的 Esc 可能已经在关弹窗：退场动画（120ms）放完才卸载，先等一下，别去点一个正在消失的关闭按钮
    await settingsDialog.waitFor({ state: 'detached', timeout: 500 }).catch(() => {})
    if (!(await settingsDialog.count())) return
    await settingsDialog.getByRole('button', { name: /^关闭/ }).click()
    await settingsDialog.waitFor({ state: 'detached', timeout: 5000 }).catch(() => {})
  }
  await closeSettings()
  // 部署提醒点：演示后端用 localStorage 的 demo-deploy-outdated 造「部署那份和自带的不同」（见 demo-deploy.ts）。
  // 有差异时图标栏「设置」和设置里的「Agent」「部署」都要亮点，重新部署后三处一起消失。
  // 提示数据（skill-updates）只在本窗口获得焦点时重读；不重载页面——设置弹窗的状态会被重载保留，重载后侧栏被盖住
  const settingsRow = () => p.locator('nav[aria-label="功能栏"]').getByRole('button', { name: '设置', exact: true })
  // 提示挂在按钮的 aria-describedby 上：放进按钮里会被算进可访问名称，按名字找「设置」就找不到了
  const hintOf = (loc) =>
    loc.evaluateAll((els) => {
      const el = els[0]
      if (!el) return ''
      const id = el.getAttribute('aria-describedby')
      return id ? (document.getElementById(id)?.textContent ?? '').trim() : ''
    })
  const waitHint = async (loc, expected) => {
    for (let i = 0; i < 80; i++) {
      if ((await hintOf(loc)) === expected) return true
      await p.waitForTimeout(100)
    }
    return false
  }
  const deployHint = '1 项部署内容有更新，需要重新部署'
  const setOutdated = (value) =>
    p.evaluate((v) => {
      if (v) localStorage.setItem('demo-deploy-outdated', v)
      else localStorage.removeItem('demo-deploy-outdated')
      window.dispatchEvent(new Event('focus'))
    }, value)
  await settingsRow().waitFor({ timeout: 8000 })
  await setOutdated('grilling')
  // 点的提示不能把按钮的名字挤掉：按「设置」还能找到它
  if ((await p.getByRole('button', { name: '设置', exact: true }).count()) !== 1)
    errors.push('部署提醒点：有差异时「设置」按钮的名字变了')
  if (!(await waitHint(settingsRow(), deployHint)))
    errors.push(`部署提醒点：侧栏「设置」上没有提示（${await hintOf(settingsRow())}）`)
  await settingsRow().click()
  const agentItem = p.getByRole('button', { name: 'Agent', exact: true })
  await agentItem.click()
  const deployItem = p.locator('nav[aria-label="Agent"]').getByRole('button', { name: '说明与技能', exact: true })
  await deployItem.waitFor({ timeout: 5000 })
  if ((await hintOf(agentItem)) !== deployHint) errors.push('部署提醒点：设置里「Agent」项上没有提示')
  if ((await hintOf(deployItem)) !== deployHint) errors.push('部署提醒点：设置里「部署」项上没有提示')
  // 进去能看到具体哪一项要更新
  await deployItem.click()
  // 部署页底部操作栏吸在滚动区底边：栏下面不能漏出列表（以前漏出半行「编码 · 3」）
  await p.getByRole('button', { name: '保存', exact: true }).last().waitFor({ timeout: 5000 })
  errors.push(...(await stickyLeakProblems(p, '设置-部署')))
  await p
    .getByText('和自带的不同，可更新')
    .first()
    .waitFor({ timeout: 5000 })
    .catch(() => errors.push('部署提醒点：部署页没有标出哪一项和自带的不同'))
  // 重新部署后三处同时消失（数据刷新后自然消失，不是本地记住一个点）
  await p.getByRole('switch', { name: 'grilling' }).click()
  await p.getByRole('button', { name: '部署', exact: true }).last().click()
  if (!(await waitHint(deployItem, ''))) errors.push('部署提醒点：重新部署后「部署」项上的提示还在')
  await check(p, '设置-部署-重新部署后提示点消失')
  await closeSettings()
  await settingsRow().waitFor({ timeout: 8000 })
  // 侧栏在设置弹窗开着时查不到（量弹窗盖住），关掉再看
  if (!(await waitHint(settingsRow(), ''))) errors.push('部署提醒点：重新部署后侧栏「设置」上的提示还在')
  // 浅色下也要能看清：同一套点样式，再造一次差异看一眼
  await p.evaluate(() => document.documentElement.classList.remove('dark'))
  await setOutdated('grilling')
  if (!(await waitHint(settingsRow(), deployHint))) errors.push('部署提醒点：浅色主题下侧栏「设置」上没有提示')
  await check(p, '设置-部署-浅色提醒点')
  // 没有差异时不能一直亮着；清掉钩子，后面的检查也不受影响
  await setOutdated('')
  if (!(await waitHint(settingsRow(), ''))) errors.push('部署提醒点：没有差异时侧栏「设置」上还有提示')
  // 回收站与对话内容搜索：删掉的对话先进回收站、能恢复；正文里搜到的对话点开能定位到那条消息。
  // 用新页面跑：这里要往对话里发消息、删对话，别把上面设置检查的数据带脏
  {
    const d = await page({ width: 1440, height: 900 })
    await d.goto(base)
    await d.getByText('购物车右上角', { exact: false }).first().click()
    const input = d.locator('#follow-up')
    const hasInput = await input.waitFor({ timeout: 10000 }).then(
      () => true,
      () => false,
    )
    if (!hasInput) errors.push('对话搜索：对话页的输入框没出来')
    else {
      // 只在正文里出现的词：标题里没有它，命令面板和侧栏都得靠搜对话内容才找得到
      await input.fill('界面检查用的独占词：紫藤花架')
      await d.keyboard.press('Enter')
      await d
        .getByText('紫藤花架')
        .first()
        .waitFor({ timeout: 10000 })
        .catch(() => errors.push('对话搜索：消息没有出现在对话里'))
      // 命令面板：命中显示成「对话标题 + 命中片段」，点它跳到那条消息
      await d.keyboard.press('Control+k')
      const search = d.getByRole('combobox').first()
      await search.fill('紫藤花架')
      await check(d, '对话搜索-命令面板命中正文', ['对话内容', '紫藤花架'])
      await d.getByRole('option').filter({ hasText: '购物车右上角' }).first().click()
      const jumped = await d
        .waitForFunction(() => /^#\/projects\/[^/]+\/[^/]+\/[^/]+$/.test(location.hash), undefined, { timeout: 5000 })
        .then(
          () => true,
          () => false,
        )
      if (!jumped) errors.push('对话搜索：点正文命中后地址里没有消息 id（没有定位到那条消息）')
      await check(d, '对话搜索-跳到那条消息')
      // 侧栏搜索框走同一份结果：正文命中列在「对话内容」分组里
      await d.locator('#sidebar-search').fill('紫藤花架')
      await check(d, '对话搜索-侧栏命中正文', ['对话内容'])
      // 回收站：删掉的对话从列表里消失，但能在设置里找到并恢复
      await d.locator('#sidebar-search').fill('购物车右上角')
      const sideRow = d.locator('aside').getByText('购物车右上角', { exact: false }).first()
      await sideRow.click({ button: 'right' })
      await d.getByRole('menuitem', { name: '删除', exact: true }).click()
      await d.getByRole('button', { name: '删除', exact: true }).last().click()
      // 侧栏右键删除没有 toast（只有任务页那个删除按钮才有），这里断言它真的从侧栏结果里消失
      await d
        .locator('aside')
        .getByText('购物车右上角', { exact: false })
        .first()
        .waitFor({ state: 'detached', timeout: 5000 })
        .catch(() => errors.push('回收站：删除后侧栏里还有这个对话'))
      await d.getByRole('button', { name: '设置', exact: true }).first().click()
      await d.getByRole('button', { name: '数据', exact: true }).click()
      await check(d, '回收站-列出已删除的对话', ['回收站', '购物车右上角', '恢复', '永久删除'])
      await d.getByRole('button', { name: '恢复', exact: true }).first().click()
      await check(d, '回收站-恢复后', ['回收站是空的'])
    }
  }

  // 英文界面的截图和以前一样放在浅色主题下看
  await p.evaluate(() => document.documentElement.classList.remove('dark'))
  // 英文界面：切到 English 后对话页的执行中提示和按钮都正常，没有 Queue
  await p.goto(base)
  await p.getByRole('button', { name: '设置', exact: true }).first().click()
  const lang = p.getByRole('combobox', { name: '语言' })
  await lang.waitFor({ timeout: 5000 }).catch(() => {})
  if (await lang.count()) {
    // 下拉是把选项渲染在弹层里的自定义列表，不是原生 select
    await lang.click()
    // 切换语言后页面会重新加载：等加载完再往下走
    const reloaded = p.waitForEvent('load', { timeout: 5000 }).catch(() => {})
    await p
      .getByRole('option', { name: /English/ })
      .first()
      .click()
    await reloaded
    await p.goto(base + '#/chat')
    await p.locator('#task-prompt').waitFor({ timeout: 10000 })
    await settle(p)
    await p.locator('#task-prompt').fill('Check the module layout')
    await sendNew(p, '英文界面')
    await p
      .locator('#follow-up')
      .waitFor({ timeout: 20000 })
      .catch(() => errors.push('英文界面：没有打开对话页'))
    await p.locator('#follow-up').fill('Also check the test setup')
    await p.waitForTimeout(300)
    await p.locator('#follow-up').press('Enter')
    // 发送成功时输入框会被清空；没清空说明没送出去（英文界面里按钮旁边容易看不出状态）
    let cleared = false
    for (let i = 0; i < 30 && !cleared; i++) {
      cleared = (await p.locator('#follow-up').innerText()).trim() === ''
      if (!cleared) await p.waitForTimeout(150)
    }
    if (!cleared) errors.push('英文界面：执行中的消息没有发出去（输入框没清空）')
    await p
      .getByText('Also check the test setup', { exact: false })
      .first()
      .waitFor({ timeout: 10000 })
      .catch(() => errors.push('英文界面：执行中发的消息没有立刻出现'))
    if (await p.getByText('Queue', { exact: false }).count()) errors.push('英文界面：还能看到 Queue')
    await check(p, '英文-执行中发消息')
    // 英文的文件面板：搜索框、计数文案都换成英文
    await p.goto(base)
    await pickProject(p, '商城前台')
    await p.getByRole('button', { name: 'Show files', exact: true }).first().click()
    await p
      .getByText('files read', { exact: false })
      .first()
      .waitFor({ timeout: 5000 })
      .catch(() => {})
    if (!(await p.getByPlaceholder('Find file').count())) errors.push('英文界面：文件面板的搜索框没有换成 Find file')
    if (!(await p.getByText('files read', { exact: false }).count())) errors.push('英文界面：文件面板的计数还是中文')
    const enPanel = p.locator('aside').filter({ has: p.getByPlaceholder('Find file') })
    await enPanel.locator('button[title="src"]').first().click()
    await enPanel
      .locator('button[title="src/App.tsx"]')
      .waitFor({ timeout: 8000 })
      .catch(() => {})
    await check(p, '文件面板-英文', ['files read'])
  } else errors.push('英文界面：设置里没有语言选择')
})
