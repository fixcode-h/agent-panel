/**
 * 界面检查分片：设置 → Agent →「挂载到 Agent」（ADR 0113）。
 * 连真实服务端跑，Agent 的配置是临时用户目录里真的文件，每一步都核对文件本身：
 * - 启动检查发现挂着的 Agent 少了一处：弹一次提示，点「去看看」到挂载页，「重新写」补上；
 * - 旧挂法点「换成新的」先问，默认不带的技能当场勾回来；
 * - 挂载只加指向、原来的内容不动，重复点不会写两份；被别的文件顶替时显示「没生效」；
 * - 手改过的地方卸下、重写都先问，取消不动文件；卸下、全部卸下后和挂载前逐字相同；
 * - 勾选：分类整组勾、恢复推荐能撤销，改了马上换挂载目录；MCP 页的「外面也用」是同一份勾选；
 *   以前单独装过的那一份移进回收站时说一声；
 * - 通用约定能改、能恢复默认，没保存的草稿换个页回来还在；
 * - 手机：不横向滚动，长地址不压到勾选框，手指点「挪到分类」是展开子菜单、不是直接挪走；
 * - 全部卸下时有手改过的：说清楚哪个还留着，不说「已全部卸下」。
 */
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { runRealShard } from './harness.mjs'
import { seedDemo } from './seed/load.mjs'

const CODEX_MINE = '# 我自己的约定\n\n用中文回答。\n'
// 换行、缩进、结尾没有换行都和面板自己写的不一样：卸下后要原样回来
const CLAUDE_SETTINGS = '{\r\n    "model": "opus"\r\n}'
const CODEX_CONFIG = 'model = "gpt-5"\n\n\n[projects."/w"]\ntrust_level = "trusted"'

/** 旧版本（ADR 0108）留下的：Codex 挂着只有一段文字的那种；Pi 记着挂了，那一段却被人删掉了 */
function leaveOldMounts({ dataDir, homeDir }) {
  const at = '2026-12-18T00:00:00.000Z'
  const block = [
    '<!-- agent-panel:start 由 Agent 面板的「挂载到 Agent」写入，卸下时删除，不要手改这一段 -->',
    '开始任何任务之前，先读下面这个文件，并照里面的约定做：',
    '',
    `\`${dataDir}/shared/AGENTS.md\``,
    '<!-- agent-panel:end -->',
  ].join('\n')
  const hash = createHash('sha256').update(block).digest('hex')
  const put = (f, text) => {
    mkdirSync(path.dirname(path.join(homeDir, f)), { recursive: true })
    writeFileSync(path.join(homeDir, f), text)
  }
  put('.codex/AGENTS.md', `${CODEX_MINE}\n${block}\n`)
  put('.codex/config.toml', CODEX_CONFIG)
  put('.pi/agent/AGENTS.md', '# 只剩我自己的\n')
  put('.claude/settings.json', CLAUDE_SETTINGS)
  mkdirSync(path.join(dataDir, 'config'), { recursive: true })
  const entry = (f) => ({ file: path.join(homeDir, f), hash, style: 'pointer', at, pad: 1 })
  writeFileSync(
    path.join(dataDir, 'config/agent-mounts.json'),
    JSON.stringify({ codex: entry('.codex/AGENTS.md'), pi: entry('.pi/agent/AGENTS.md') }),
  )
}

const shard = async ({ base, page, check, errors, api }) => {
  await seedDemo(api)
  const at = (f) => path.join(api.tmp, 'home', f)
  const read = (f) => (existsSync(at(f)) ? readFileSync(at(f), 'utf8') : null)
  const mount = path.join(api.dataDir, 'mount')
  const mounted = (f) => existsSync(path.join(mount, f))
  const count = (text, re) => (text?.match(re) ?? []).length
  const want = (ok, what) => ok || errors.push(what)

  const p = await page({ width: 1440, height: 900 })
  const row = (cli) => p.locator(`[data-mount="${cli}"]`)
  const pill = (cli, label) => row(cli).getByText(label, { exact: true }).waitFor({ timeout: 8000 })
  const btn = (cli, name) => row(cli).getByRole('button', { name, exact: true })
  const expand = (cli, q = p) =>
    q
      .locator(`[data-mount="${cli}"]`)
      .getByRole('button', { name: /^看写进去的内容/ })
      .click()
  const dialog = p.getByRole('dialog').last()
  const cell = (name, agent) => p.getByRole('checkbox', { name: `${name} · ${agent}`, exact: true })
  const open = async (q = p) => {
    await q.goto(base)
    await q.locator('nav[aria-label="功能栏"]').getByRole('button', { name: '设置', exact: true }).click()
    await q.locator('nav[aria-label="设置分类"]').getByRole('button', { name: '挂载到 Agent', exact: true }).click()
    await q.locator('[data-mount="codex"]').waitFor({ timeout: 8000 })
  }

  // ---- 启动检查：Pi 记着挂了，那一段却不见了。打开面板就提示，点过去能直接补上 ----
  await p.goto(base)
  await p.getByText('挂载到 Pi 的内容要检查').waitFor({ timeout: 10000 })
  await check(p, '挂载-启动时提醒', ['面板写的内容少了一处', '去看看'])
  await p.getByRole('button', { name: '去看看', exact: true }).click()
  await pill('pi', '少了一处')
  await pill('codex', '旧挂法')
  await pill('claude', '没挂载')
  want(read('.codex/AGENTS.md').includes('shared/AGENTS.md'), '升级后用户没点之前，旧的那一段不该被动')
  await btn('pi', '重新写').click()
  await pill('pi', '已挂载')
  want(count(read('.pi/agent/AGENTS.md'), /agent-panel:start/g) === 1, '重新写：Pi 的那一段没补上')
  await expand('claude')
  await check(p, '挂载-将写入', ['挂载时会写这几处', '挂上去会带', 'settings.json', 'CLAUDE.md', '挂什么', '通用约定'])
  want(read('.claude/CLAUDE.md') === null, '只是展开看，不该写文件')

  // ---- 旧挂法换成新的：先问，以前读得到、默认不带的技能当场勾回来 ----
  await btn('codex', '换成新的').click()
  await dialog.locator('[data-lost="grilling"]').click()
  await check(p, '挂载-换成新的', ['Codex 换成新的挂法', '换过去默认不带', 'grilling'])
  await dialog.getByRole('button', { name: '换成新的', exact: true }).click()
  await pill('codex', '已挂载')
  const codexDoc = read('.codex/AGENTS.md')
  want(codexDoc.startsWith(CODEX_MINE) && codexDoc.includes('mount/codex/AGENTS.md'), '换新：Codex 的全局说明不对')
  want(!codexDoc.includes('shared/AGENTS.md'), '换新：旧的那一段还在')
  want(lstatSync(at('.agents/skills/agent-panel')).isSymbolicLink(), '换新：技能目录应该是一个指过来的链接')
  want(existsSync(at('.agents/skills/agent-panel/grilling/SKILL.md')), '换新：勾回来的技能没带上')
  want(await cell('grilling', 'Codex').isChecked(), '换新：勾回来的技能在下面的表里应该勾着')

  // ---- 挂载 Claude Code：只加指向；马上再点一次也只有一份 ----
  await btn('claude', '挂载').click()
  await btn('claude', '挂载')
    .click({ force: true, timeout: 800 })
    .catch(() => {})
  await pill('claude', '已挂载')
  const claudeDoc = read('.claude/CLAUDE.md')
  const claudeSettings = read('.claude/settings.json')
  want(count(claudeDoc, /\n@.*mount\/claude\/AGENTS\.md\n/g) === 1, 'Claude Code 的全局说明里应该正好一行导入')
  const market = JSON.parse(claudeSettings).extraKnownMarketplaces?.['agent-panel']?.source?.path
  want(market === path.join(mount, 'claude'), 'Claude Code 的设置里没有登记面板的挂载目录')
  await check(p, '挂载-已挂载', ['3 个已挂载', '全部卸下', '写了这几处'])

  // ---- 被顶替：Codex 有 AGENTS.override.md 时只读那一个，不能还显示「已挂载」；重写没用就不给按钮 ----
  writeFileSync(at('.codex/AGENTS.override.md'), '临时换一份约定\n')
  await open()
  await pill('codex', '没生效')
  await check(p, '挂载-被顶替', ['现在只读', 'AGENTS.override.md', '新开的会话就能读到'])
  want((await btn('codex', '重新写').count()) === 0, '被顶替：重写一遍还是读不到，不该给「重新写」')
  rmSync(at('.codex/AGENTS.override.md'))

  // ---- 手改过：卸下、重新写都先问，取消不动文件；重写后和刚挂载时一样 ----
  const touched = codexDoc.replace('mount/codex/AGENTS.md', 'mount/codex/别的.md')
  writeFileSync(at('.codex/AGENTS.md'), touched)
  await open()
  await pill('codex', '被改过')
  await btn('codex', '卸下').click()
  await check(p, '挂载-被改过先问', ['从 Codex 卸下？', '继续的话里面的改动会丢', '文件里别的内容不动'])
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  want(read('.codex/AGENTS.md') === touched, '卸下：点了取消，文件不该被动')
  await btn('codex', '重新写').click()
  await dialog.getByRole('button', { name: '重新写', exact: true }).click()
  await pill('codex', '已挂载')
  want(read('.codex/AGENTS.md') === codexDoc, '重新写：应该和刚挂载时一样')

  // ---- 勾选：分类整组勾、只换挂载目录；恢复推荐能撤销 ----
  const has = (n) => mounted(`claude/agent-panel/skills/${n}/SKILL.md`)
  want(!has('systematic-debugging'), '默认不带的技能不该在挂载目录里')
  // 这一个以前用「安装到 Agent」单独装过：勾上后两份会重复，那一份移进回收站，要说一声，不能悄悄没了
  await api.call('POST', '/library/agent-skills/install', { skill: 'systematic-debugging', agent: 'claude' })
  await open()
  await cell('常用', 'Claude Code').click()
  await api.waitFor(() => has('systematic-debugging'), { label: '勾上整组后挂载目录里多出这组的技能' })
  await p.getByText('以前单独装的 systematic-debugging 移进了回收站').waitFor({ timeout: 5000 })
  want(!existsSync(at('.claude/skills/systematic-debugging')), '勾上以前单独装过的技能：那一份应该移走')
  want(await cell('systematic-debugging', 'Claude Code').isChecked(), '勾整组：组里每一项都该勾上')
  await check(p, '挂载-整组勾上', ['常用', 'UE 写代码', '默认'])
  await p.getByRole('button', { name: '恢复推荐', exact: true }).click()
  await api.waitFor(() => !has('systematic-debugging'), { label: '恢复推荐后多带的技能删掉' })
  await p.getByRole('button', { name: '撤销', exact: true }).click()
  await api.waitFor(() => has('systematic-debugging'), { label: '撤销后回到恢复之前的勾选' })
  want(read('.claude/settings.json') === claudeSettings, '改勾选只换挂载目录，不该动 Agent 的配置')

  // ---- 通用约定：保存、恢复默认都马上落到挂载目录 ----
  const rules = () => readFileSync(path.join(mount, 'claude/AGENTS.md'), 'utf8')
  const body = p.getByRole('textbox', { name: '通用约定' })
  const text = await body.inputValue()
  want(!/set_plan|子对话|授权卡/.test(text), '通用约定：默认内容里不该有面板才有的东西')
  await body.fill(`${text}\n\n## 我加的\n\n提交前先跑测试。\n`)
  // 没保存就跳去别的页：写的字还在
  await p.getByRole('button', { name: '去改全局说明', exact: true }).click()
  await p.locator('nav[aria-label="设置分类"]').getByRole('button', { name: '挂载到 Agent', exact: true }).click()
  await p.getByText('已修改，保存后生效').waitFor({ timeout: 5000 })
  want((await body.inputValue()).includes('提交前先跑测试。'), '通用约定：没保存的草稿换个页回来就没了')
  await p.getByRole('button', { name: '保存', exact: true }).click()
  await p.getByText('已保存').first().waitFor({ timeout: 5000 })
  want(rules().includes('提交前先跑测试。'), '通用约定：保存后 Agent 读的那份里没有新加的内容')
  await p.getByRole('button', { name: '恢复默认', exact: true }).click()
  await p.getByText('已恢复默认').first().waitFor({ timeout: 5000 })
  want(!rules().includes('提交前先跑测试。'), '通用约定：恢复默认后 Agent 读的那份里还有改过的内容')

  // ---- MCP 页的「外面也用」：勾上写进 Codex 的配置，取消就撤掉 ----
  const server = { name: 'docs', transport: 'stdio', command: 'node', args: ['x.mjs'], env: {}, url: '', headers: {} }
  await api.call('PUT', '/mcp-tools/docs', { mode: 'create', server, clis: [] })
  await p.goto(base)
  await p.locator('nav[aria-label="功能栏"]').getByRole('button', { name: 'MCP 工具', exact: true }).click()
  const outside = p.getByRole('checkbox', { name: '在面板外的 Codex 里也用 docs', exact: true })
  // 挂上去时已经写了面板入口（panel-tools）那一条和三个自动保护的钩子，这里只看 docs 的来去
  const codexBefore = read('.codex/config.toml')
  want(codexBefore.includes('[mcp_servers.panel-tools]'), 'Codex 的配置里没有面板入口那一条')
  want(codexBefore.includes('hook.mjs'), '挂载：自动保护的钩子没写进 Codex 的配置')
  await outside.click()
  await api.waitFor(() => read('.codex/config.toml')?.includes('[mcp_servers.docs]'), { label: '勾上后写进 Codex' })
  want(read('.codex/config.toml').startsWith(CODEX_CONFIG), '写 MCP 条目：Codex 配置里原来的内容不该动')
  await check(p, '挂载-外面也用', ['外面也用', 'docs'])
  await outside.click()
  await api.waitFor(() => read('.codex/config.toml') === codexBefore, { label: '取消后 Codex 的配置逐字还原' })

  // ---- 手机：三段都放得下；长地址不压到勾选框；手指点「挪到分类」先展开，不能一点就挪走了 ----
  const url = 'https://mcp.example.com/a-rather-long-path-without-any-break/v1/mcp'
  const remote = { name: 'remote', transport: 'http', command: '', args: [], env: {}, url, headers: {} }
  await api.call('PUT', '/mcp-tools/remote', { mode: 'create', server: remote, clis: [] })
  const m = await page({ width: 1440, height: 900 }, { hasTouch: true })
  await open(m)
  await expand('codex', m)
  await m.locator('[data-pick-group="mine"] button[aria-expanded]').first().click()
  await m.setViewportSize({ width: 390, height: 844 })
  const remoteRow = m.locator('[data-pick-row="mcp:remote"]')
  await remoteRow.scrollIntoViewIfNeeded()
  await check(m, '挂载-手机', ['挂到哪', '挂什么', '约定', 'remote'])
  const wide = await remoteRow.evaluate((el) =>
    [...el.querySelectorAll('span')].some((s) => s.clientWidth && s.scrollWidth > s.clientWidth + 1),
  )
  want(!wide, '手机：MCP 的长地址超出了自己那一栏，压到勾选框上')
  const moved = async () => (await api.call('GET', '/mounts')).categoryOf['mcp:remote']
  await remoteRow.getByRole('button', { name: '更多', exact: true }).tap()
  await m.getByRole('menuitem', { name: '挪到分类' }).tap()
  await m.getByRole('menuitem', { name: '配置表' }).waitFor({ timeout: 5000 })
  want(!(await moved()), '手机：点「挪到分类」只该展开，条目却已经挪走了')
  await check(m, '挂载-手机挪分类', ['常用', '配置表'])
  await m.getByRole('menuitem', { name: '配置表' }).tap()
  await api.waitFor(async () => (await moved()) === 'tables', { label: '手机上挪到选的那个分类' })
  await m.close()
  await open()

  // ---- 卸下一个、全部卸下：和挂载前逐字相同 ----
  await btn('claude', '卸下').click()
  await pill('claude', '没挂载')
  want(read('.claude/CLAUDE.md') === null, '卸下：Claude Code 的全局说明是挂载时才有的，应该删掉')
  want(read('.claude/settings.json') === CLAUDE_SETTINGS, '卸下：Claude Code 的设置应该和挂载前逐字相同')
  // Codex 那一段手改过：别的都撤，它留着，要说清楚；看过以后在它那一行卸下
  writeFileSync(at('.codex/AGENTS.md'), touched)
  await p.getByRole('button', { name: '全部卸下', exact: true }).click()
  await dialog.getByRole('button', { name: '全部卸下', exact: true }).click()
  await p.getByText('Codex 里有被改过的，先留着没动').waitFor({ timeout: 8000 })
  want((await p.getByText('已全部卸下').count()) === 0, '全部卸下：还有留着的，不该说「已全部卸下」')
  want(read('.codex/AGENTS.md') === touched, '全部卸下：手改过的那一处不该被动')
  await btn('codex', '卸下').click()
  await dialog.getByRole('button', { name: '卸下', exact: true }).click()
  await pill('codex', '没挂载')
  await pill('pi', '没挂载')
  want(read('.codex/AGENTS.md') === CODEX_MINE, '全部卸下：Codex 的全局说明应该和挂载前逐字相同')
  want(read('.codex/config.toml') === CODEX_CONFIG, '全部卸下：Codex 的配置应该和挂载前逐字相同')
  want(!existsSync(at('.agents/skills/agent-panel')), '全部卸下：技能目录里的链接应该撤掉')
  want(read('.pi/agent/AGENTS.md') === '# 只剩我自己的\n', '全部卸下：Pi 的全局说明应该和挂载前逐字相同')
  want(!mounted('claude') && !mounted('codex'), '全部卸下：挂载目录里不该还留着给它们的内容')
  await check(p, '挂载-全部卸下', ['没挂载', '挂什么'])
}

await runRealShard(import.meta.filename, shard, { beforeStart: leaveOldMounts })
