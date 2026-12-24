/**
 * 界面检查分片：设置 → Agent →「挂载到 Agent」（ADR 0108）。
 * 连真实服务端跑，Agent 的全局说明文件是临时用户目录里真的文件：
 * - 挂载后那个文件里多出面板的一段，原来的内容不动；卸下后和挂载前一模一样；重复点不会写两段；
 * - Codex 的全局说明被 AGENTS.override.md 顶替时显示「没生效」；
 * - 手改过那一段后状态变成「被改过」，卸下先弹确认，取消不动文件；
 * - 通用约定能改、能恢复默认；技能索引取消勾选后，生成的 AGENTS.md 里不再有这个技能。
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { runRealShard } from './harness.mjs'
import { seedDemo } from './seed/load.mjs'

await runRealShard(import.meta.filename, async ({ base, page, check, errors, api }) => {
  await seedDemo(api)
  const home = path.join(api.tmp, 'home')
  const codexDoc = path.join(home, '.codex/AGENTS.md')
  const claudeDoc = path.join(home, '.claude/CLAUDE.md')
  const MINE = '# 我自己的约定\n\n用中文回答。\n'
  mkdirSync(path.dirname(codexDoc), { recursive: true })
  writeFileSync(codexDoc, MINE)
  const read = (f) => (existsSync(f) ? readFileSync(f, 'utf8') : null)
  const blocks = (f) => (read(f)?.match(/agent-panel:start/g) ?? []).length

  const p = await page({ width: 1440, height: 900 })
  const row = (cli) => p.locator(`[data-mount="${cli}"]`)
  const open = async () => {
    await p.goto(base)
    await p.locator('nav[aria-label="功能栏"]').getByRole('button', { name: '设置', exact: true }).click()
    await p.getByRole('button', { name: 'Agent', exact: true }).click()
    await p.locator('nav[aria-label="Agent"]').getByRole('button', { name: '挂载到 Agent', exact: true }).click()
    await row('codex').waitFor({ timeout: 8000 })
  }
  await open()
  await check(p, '挂载-初始', ['挂载到 Agent', '没挂载', '面板目录的 AGENTS.md', '技能索引', 'brainstorming'])

  // 展开看将写入的内容：Codex 是文字指引，Claude Code 是一行导入
  await row('codex').getByRole('button', { name: '看写进去的那一段：Codex' }).click()
  await row('claude')
    .getByRole('button', { name: /看写进去的那一段/ })
    .click()
  await check(p, '挂载-将写入', ['将写入的内容', '开始任何任务之前，先读下面这个文件', 'shared/AGENTS.md'])

  // 挂载 Codex：原来的内容还在，后面多一段；马上再点一次也只有一段
  const mountBtn = row('codex').getByRole('button', { name: '挂载', exact: true })
  await mountBtn.click()
  await mountBtn.click({ force: true, timeout: 800 }).catch(() => {})
  await row('codex').getByText('已挂载', { exact: true }).waitFor({ timeout: 8000 })
  const after = read(codexDoc) ?? ''
  if (!after.startsWith(MINE)) errors.push('挂载：Codex 全局说明里原来的内容被动了')
  if (blocks(codexDoc) !== 1) errors.push(`挂载：Codex 全局说明里应该正好一段，现在 ${blocks(codexDoc)} 段`)
  if (!after.includes('shared/AGENTS.md')) errors.push('挂载：写进去的那一段没有指到面板目录的 AGENTS.md')
  const shared = path.join(api.dataDir, 'shared/AGENTS.md')
  if (!read(shared)?.includes('## 技能')) errors.push('挂载：面板目录的 AGENTS.md 没生成或没有技能索引')

  // Codex 有 AGENTS.override.md 时只读那一个：不能还显示「已挂载」，展开说清楚怎么办；空文件和删掉后恢复
  const override = path.join(home, '.codex/AGENTS.override.md')
  writeFileSync(override, '临时换一份约定\n')
  await open()
  await row('codex').getByText('没生效', { exact: true }).waitFor({ timeout: 8000 })
  await row('codex').getByRole('button', { name: '看写进去的那一段：Codex' }).click()
  await check(p, '挂载-被顶替', ['没生效', 'AGENTS.override.md', '新开的会话就能读到'])
  writeFileSync(override, '\n')
  await open()
  await row('codex').getByText('已挂载', { exact: true }).waitFor({ timeout: 8000 })
  rmSync(override)
  // 重开设置后那一行收起来了：再展开，后面核对写进去的内容
  await row('codex').getByRole('button', { name: '看写进去的那一段：Codex' }).click()

  // 挂载 Claude Code：文件原来没有，写出来只有那一段
  await row('claude').getByRole('button', { name: '挂载', exact: true }).click()
  await row('claude').getByText('已挂载', { exact: true }).waitFor({ timeout: 8000 })
  if (!/\n@.*shared\/AGENTS\.md\n/.test(read(claudeDoc) ?? ''))
    errors.push('挂载：Claude Code 的全局说明里没有导入那一行')
  await check(p, '挂载-已挂载', ['已挂载', '2 个已挂载', '全部卸下', '面板写的内容'])

  // 卸下 Claude Code：只有面板那一段的文件整个删掉
  await row('claude').getByRole('button', { name: '卸下', exact: true }).click()
  await row('claude').getByText('没挂载', { exact: true }).waitFor({ timeout: 8000 })
  if (read(claudeDoc) !== null) errors.push('卸下：Claude Code 的全局说明只有面板那一段，卸下后应该删掉文件')

  // 手改 Codex 那一段：刷新后是「被改过」，卸下先问，取消不动文件
  writeFileSync(codexDoc, after.replace('开始任何任务之前，', '有空的时候，'))
  await open()
  await row('codex').getByText('被改过', { exact: true }).waitFor({ timeout: 8000 })
  await row('codex').getByRole('button', { name: '卸下', exact: true }).click()
  await check(p, '挂载-被改过先问', ['卸下并删掉这一段？', '有空的时候', '块外面的内容不动'])
  await p.getByRole('button', { name: '取消', exact: true }).click()
  if (blocks(codexDoc) !== 1) errors.push('卸下：点了取消，文件不该被动')
  // 换成最新的：确认后恢复成面板写的样子
  await row('codex').getByRole('button', { name: '更新', exact: true }).click()
  await p.getByRole('button', { name: '换成最新的', exact: true }).click()
  await row('codex').getByText('已挂载', { exact: true }).waitFor({ timeout: 8000 })
  if (read(codexDoc) !== after) errors.push('更新：换成最新的之后，文件应该和刚挂载时一样')
  // 卸下：和挂载前一模一样
  await row('codex').getByRole('button', { name: '卸下', exact: true }).click()
  await row('codex').getByText('没挂载', { exact: true }).waitFor({ timeout: 8000 })
  if (read(codexDoc) !== MINE) errors.push('卸下：Codex 的全局说明应该和挂载前一模一样')

  // 全部卸下：挂两个再一起卸
  await row('codex').getByRole('button', { name: '挂载', exact: true }).click()
  await row('codex').getByText('已挂载', { exact: true }).waitFor({ timeout: 8000 })
  await row('claude').getByRole('button', { name: '挂载', exact: true }).click()
  await row('claude').getByText('已挂载', { exact: true }).waitFor({ timeout: 8000 })
  await p.getByRole('button', { name: '全部卸下', exact: true }).click()
  await p.getByRole('dialog').getByRole('button', { name: '全部卸下', exact: true }).click()
  await row('codex').getByText('没挂载', { exact: true }).waitFor({ timeout: 8000 })
  if (read(codexDoc) !== MINE || read(claudeDoc) !== null) errors.push('全部卸下：两个文件应该都回到挂载前')

  // 通用约定：改了保存，生成的文件跟着变；恢复默认
  const body = p.getByRole('textbox', { name: '通用约定' })
  const before = await body.inputValue()
  if (/set_plan|子对话|授权卡/.test(before)) errors.push('通用约定：默认内容里不该有面板才有的东西')
  await body.fill(`${before}\n\n## 我加的\n\n提交前先跑测试。\n`)
  await p.getByRole('button', { name: '保存', exact: true }).click()
  await p.getByText('已保存').first().waitFor({ timeout: 5000 })
  if (!read(shared)?.includes('提交前先跑测试。')) errors.push('通用约定：保存后生成的文件里没有新加的内容')
  await p
    .getByRole('radio', { name: '整份文件' })
    .or(p.getByRole('button', { name: '整份文件' }))
    .first()
    .click()
  await check(p, '挂载-整份文件', ['Agent 面板的通用约定', '提交前先跑测试。', '## 技能'])
  await p.getByRole('button', { name: '恢复默认', exact: true }).click()
  await p.getByText('已恢复默认').first().waitFor({ timeout: 5000 })
  if (read(shared)?.includes('提交前先跑测试。')) errors.push('通用约定：恢复默认后生成的文件里还有改过的内容')

  // 技能索引：取消勾选后文件里不再列它，再勾回来
  const skill = p.locator('[data-shared-skill="brainstorming"]').getByRole('checkbox')
  await skill.click()
  await api.waitFor(() => !read(shared)?.includes('`brainstorming`'), { label: '取消勾选后索引里去掉 brainstorming' })
  await skill.click()
  await api.waitFor(() => read(shared)?.includes('`brainstorming`'), { label: '勾回来后索引里有 brainstorming' })
  await check(p, '挂载-技能索引', ['技能索引', '个列进去'])
})
