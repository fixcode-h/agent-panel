/**
 * 界面检查分片：挂载页上的「自动保护」「一起用的工具」和项目「能力」页的「项目指路」（ADR 0115）。
 * 连真实服务端跑，改的是临时用户目录、项目目录里真的文件，每一步都核对文件本身：
 * - 三个自动保护默认勾着；Codex 要先点一次信任，没点时这一行说清楚去哪点，点过（它自己写的记录）就不再说；
 * - 去掉一个只是不判断它，不动 Codex 的配置（动了又要重新点信任）；三个都去掉才撤掉钩子；
 * - 一起用的工具：接上往 Agent 的配置里写一条，撤掉逐字还原；自己加过设置的先问；没装的只说去哪装；和挂没挂载没关系；
 * - 指路：从挂载页跳到项目的「能力」页，先看内容再写进 AGENTS.md，撤掉后和原来一样；
 * - 手机宽度下不横向滚动。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { runRealShard } from './harness.mjs'
import { seedDemo } from './seed/load.mjs'

const URL = 'http://127.0.0.1:9977/mcp'
const CODEX_CONFIG = 'model = "gpt-5"\n\n[mcp_servers.mine]\ncommand = "node"'
const RULES = '# 约定\n\n提交前跑一遍测试。'
const MANIFEST = {
  id: 'demo',
  name: '示例插件',
  version: '1.0.0',
  api: 8,
  server: 'server.mjs',
  mcpServers: ['demo'],
  toolNames: { demo_look: '看状态' },
  mount: {
    tools: [{ id: 'main', label: '示例工具', via: 'entry', recommend: true, category: 'common', tools: ['demo_look'] }],
  },
}
const SERVER = `const look = {
  name: 'demo_look',
  description: '看状态',
  inputSchema: { type: 'object', properties: {} },
  external: {},
  call: async () => ({ content: [{ type: 'text', text: '好' }] }),
}
const tools = () => [look]
const servers = [{ name: 'demo', summary: '示例', tools }]
export default () => ({
  tools: () => ({ servers }),
  catalog: () => ({ servers }),
  companions: async (c) => {
    const on = {}
    for (const { id } of c.clis) on[id] = (await c.entries(id)).helper?.url === '${URL}'
    return [
      { id: 'helper', name: '示例助手', desc: '编辑器里的助手，自己带 MCP 服务', installed: true, entry: { name: 'helper', url: '${URL}' }, on },
      { id: 'absent', name: '没装的助手', desc: '这台电脑上没有', installed: false, url: 'https://example.com/absent',
        note: '在编辑器的扩展市场里搜「没装的助手」安装，装好以后回到这里点「接上」就行，不用重启编辑器', entry: { name: 'absent', url: '${URL}2' }, on: {} },
    ]
  },
})
`

await runRealShard(import.meta.filename, async ({ base, page, check, errors, api }) => {
  await seedDemo(api)
  const put = (f, text) => {
    mkdirSync(path.dirname(f), { recursive: true })
    writeFileSync(f, text)
  }
  const plugin = path.join(api.tmp, 'demo-plugin')
  put(path.join(plugin, 'plugin.json'), JSON.stringify(MANIFEST))
  put(path.join(plugin, 'server.mjs'), SERVER)
  const { token } = await api.call('POST', '/plugins/install/dir', { dir: plugin })
  await api.call('POST', '/plugins/install/confirm', { token })
  const config = path.join(api.tmp, 'home/.codex/config.toml')
  put(config, CODEX_CONFIG)
  // 「游戏客户端」当成 UE 项目：有 .uproject、有 Lua
  const game = (await api.call('GET', '/projects')).find((x) => x.path?.endsWith('game-client'))
  const agents = path.join(game.path, 'AGENTS.md')
  put(path.join(game.path, 'Game.uproject'), '{}')
  put(path.join(game.path, 'Content/Script/main.lua'), 'return {}\n')
  put(agents, RULES)

  const want = (ok, what) => ok || errors.push(what)
  const read = (f) => (existsSync(f) ? readFileSync(f, 'utf8') : '')
  const open = async (p) => {
    await p.goto(base)
    await p.locator('nav[aria-label="功能栏"]').getByRole('button', { name: '设置', exact: true }).click()
    await p.getByRole('button', { name: 'Agent', exact: true }).click()
    await p.locator('nav[aria-label="Agent"]').getByRole('button', { name: '挂载到 Agent', exact: true }).click()
    await p.locator('[data-mount="codex"]').waitFor({ timeout: 8000 })
    // 只有「常用」一开始是展开的
    await p.locator('[data-pick-group="guard"] button[aria-expanded="false"]').click()
  }
  const p = await page({ width: 1440, height: 1000 })
  const codex = p.locator('[data-mount="codex"]')
  const guard = (name) => p.getByRole('checkbox', { name: `${name} · Codex`, exact: true })
  const helper = p.locator('[data-pick-row="companion:helper"]')
  const dialog = p.getByRole('dialog').last()
  await open(p)

  // ---- 一起用的工具：没挂载也能接；撤掉逐字还原；自己加过设置的先问 ----
  await helper.scrollIntoViewIfNeeded()
  await check(p, '自动保护-一起用的工具', ['一起用的工具', '示例助手', '没装的助手', '没装', '去安装', '接上'])
  const absent = p.locator('[data-pick-row="companion:absent"]')
  want((await absent.getByRole('button', { name: /接到/ }).count()) === 0, '没装的工具不该给「接上」')
  const connect = helper.getByRole('button', { name: '把 示例助手 接到 Codex', exact: true })
  const drop = helper.getByRole('button', { name: '把 示例助手 从 Codex 撤掉', exact: true })
  await connect.click()
  await p.getByText(/已接到 Codex（写在 .*config\.toml）/).waitFor({ timeout: 8000 })
  want(read(config).startsWith(CODEX_CONFIG) && read(config).includes(URL), '接上：Codex 的配置里没写对')
  await check(p, '自动保护-接上了', ['已接上', '撤掉'])
  await drop.click()
  await connect.waitFor({ timeout: 8000 })
  want(read(config) === CODEX_CONFIG, '撤掉：Codex 的配置应该和接之前逐字相同')
  await connect.click()
  await drop.waitFor({ timeout: 8000 })
  put(config, read(config).replace(`url = "${URL}"`, `url = "${URL}"\nstartup_timeout_sec = 30`))
  await open(p)
  await drop.click()
  await check(p, '自动保护-撤掉先问', ['从 Codex 撤掉 示例助手？', '你自己加的设置'])
  await dialog.getByRole('button', { name: '一起删掉', exact: true }).click()
  await connect.waitFor({ timeout: 8000 })
  want(read(config) === CODEX_CONFIG, '问过再撤：连自己加的那一项一起删，别的不动')

  // ---- 自动保护：默认勾着；没点信任时说去哪点，点过就不说了 ----
  await codex.getByRole('button', { name: '挂载', exact: true }).click()
  await codex.getByText(/还没信任这几个自动保护/).waitFor({ timeout: 8000 })
  for (const name of ['P4 自动签出', '改完自动检查', '教训提醒'])
    want(await guard(name).isChecked(), `「${name}」第一次挂载应该默认勾上`)
  await check(p, '自动保护-等你信任', ['自动保护', '还没信任', 'Hooks need review', 'Trust all and continue'])
  const hooked = read(config)
  want(hooked.includes('hook.mjs'), '挂载：钩子没写进 Codex 的配置')
  await guard('改完自动检查').click()
  await api.waitFor(
    async () =>
      !(await api.call('GET', '/mounts')).agents.find((a) => a.cli === 'codex').checked.includes('hook:verify'),
    {
      label: '去掉「改完自动检查」存下来',
    },
  )
  want(read(config) === hooked, '去掉一个自动保护：不该动 Codex 的配置，动了又要重新点信任')
  // 在 Codex 里点「全部信任」以后它自己写的
  const trusted = ['pre_tool_use', 'post_tool_use', 'stop'].map(
    (e) => `\n[hooks.state."${config}:${e}:0:0"]\ntrusted_hash = "sha256:00"\n`,
  )
  put(config, hooked + trusted.join(''))
  await open(p)
  await codex.getByText('已挂载', { exact: true }).waitFor({ timeout: 8000 })
  want((await codex.getByText(/还没信任/).count()) === 0, '点过信任了，不该还说没信任')
  await guard('P4 自动签出').click()
  await guard('教训提醒').click()
  await api.waitFor(() => !/hook/.test(read(config)), { label: '三个都去掉：钩子和信任记录一起撤掉' })
  await codex.getByRole('button', { name: '卸下', exact: true }).click()
  await codex.getByText('没挂载', { exact: true }).waitFor({ timeout: 8000 })
  want(read(config) === CODEX_CONFIG, '卸下：Codex 的配置应该和挂载前逐字相同')

  // ---- 项目指路：从挂载页跳过去，先看再写，撤掉和原来一样 ----
  await p.getByRole('button', { name: '选一个项目', exact: true }).click()
  await p.getByRole('menuitem', { name: game.name, exact: true }).click()
  const card = p.locator('[data-project-guide]')
  await card.scrollIntoViewIfNeeded()
  await check(p, '项目指路-没写', ['项目指路', '看看写什么'])
  await card.getByRole('button', { name: '看看写什么', exact: true }).click()
  await check(p, '项目指路-看内容', ['会接在', 'AGENTS.md', '点了马上写进文件'])
  want(read(agents) === RULES, '只是看看，不该写文件')
  await dialog.getByRole('button', { name: '写进 AGENTS.md', exact: true }).click()
  await p.locator('[data-project-guide="ours"]').waitFor({ timeout: 8000 })
  want(read(agents).startsWith(RULES) && read(agents).includes('agent-panel:tools:start'), '指路没写进项目的 AGENTS.md')
  await check(p, '项目指路-写着', ['项目指路', '写着', '看内容'])
  await p.setViewportSize({ width: 390, height: 844 })
  await card.scrollIntoViewIfNeeded()
  await check(p, '项目指路-手机', ['项目指路', '撤掉'])
  await p.setViewportSize({ width: 1440, height: 1000 })
  await card.getByRole('button', { name: '撤掉', exact: true }).click()
  await dialog.getByRole('button', { name: '撤掉', exact: true }).click()
  await p.locator('[data-project-guide="none"]').waitFor({ timeout: 8000 })
  want(read(agents) === RULES, '撤掉指路：AGENTS.md 应该和原来逐字相同')

  // ---- 手机：接上的按钮、说明都放得下 ----
  const m = await page({ width: 1440, height: 1000 }, { hasTouch: true })
  await open(m)
  await m.setViewportSize({ width: 390, height: 844 })
  await m.locator('[data-pick-row="companion:absent"]').scrollIntoViewIfNeeded()
  await check(m, '自动保护-手机', ['一起用的工具', '示例助手', '没装'])
})
