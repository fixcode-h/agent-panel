/**
 * 界面检查分片：设置 → Agent →「挂载到 Agent」里的「外面能做什么」和「开机自动启动面板」（ADR 0114）。
 * 连真实服务端跑，插件是现写的一个：
 * - 一个 Agent 都没挂时整段不显示；挂上后只列勾着的工具用得上的行，取消勾选那一行跟着消失；
 * - 每行直接做 / 先问我 / 不许 三选一，改了马上存；偏离默认的才有「恢复默认」；重开页面还是改过的样子；
 * - 自动启动在这台机器上开不了：开关是灰的，旁边写着原因；
 * - 手机宽度下不横向滚动，选项都点得到。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { runRealShard } from './harness.mjs'
import { seedDemo } from './seed/load.mjs'

const MANIFEST = {
  id: 'demo',
  name: '示例插件',
  version: '1.0.0',
  api: 8,
  server: 'server.mjs',
  mcpServers: ['demo'],
  toolNames: { demo_look: '看状态', demo_run: '跑命令', demo_render: '出图' },
  mount: {
    tools: [
      {
        id: 'main',
        label: '示例工具',
        via: 'entry',
        recommend: true,
        category: 'common',
        tools: ['demo_look', 'demo_run'],
      },
      { id: 'render', label: '示例出图', via: 'entry', category: 'image', tools: ['demo_render'] },
    ],
    perms: [
      { id: 'read', label: '看状态', default: 'allow', groups: ['main'] },
      {
        id: 'run',
        label: '跑命令',
        desc: '收不回的命令不管这里选什么都会单独再问你一次，命令写得很长时这一行说明也要好好换行',
        default: 'ask',
        groups: ['main'],
      },
      { id: 'render', label: '出图', default: 'deny', groups: ['render'] },
    ],
  },
}
const SERVER = `const tool = (name, perm) => ({
  name,
  description: name,
  inputSchema: { type: 'object', properties: {} },
  external: { perm },
  call: async () => ({ content: [{ type: 'text', text: name }] }),
})
const tools = () => [tool('demo_look', 'read'), tool('demo_run', 'run'), tool('demo_render', 'render')]
const servers = [{ name: 'demo', summary: '示例', tools }]
export default () => ({ tools: () => ({ servers }), catalog: () => ({ servers }) })
`

await runRealShard(import.meta.filename, async ({ base, page, check, errors, api }) => {
  await seedDemo(api)
  const dir = path.join(api.tmp, 'demo-plugin')
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(MANIFEST))
  writeFileSync(path.join(dir, 'server.mjs'), SERVER)
  const { token } = await api.call('POST', '/plugins/install/dir', { dir })
  await api.call('POST', '/plugins/install/confirm', { token })

  const want = (ok, what) => ok || errors.push(what)
  const open = async (p) => {
    await p.goto(base)
    await p.locator('nav[aria-label="功能栏"]').getByRole('button', { name: '设置', exact: true }).click()
    await p.getByRole('button', { name: 'Agent', exact: true }).click()
    await p.locator('nav[aria-label="Agent"]').getByRole('button', { name: '挂载到 Agent', exact: true }).click()
    await p.locator('[data-mount="codex"]').waitFor({ timeout: 8000 })
  }
  const p = await page({ width: 1440, height: 1000 })
  const row = (id, q = p) => q.locator(`[data-perm="${id}"]`)
  const choice = (id, name, q = p) => row(id, q).getByRole('radio', { name, exact: true })
  const ids = () => p.locator('[data-perm]').evaluateAll((list) => list.map((x) => x.dataset.perm))
  /** 服务端现在存的是哪一档 */
  const saved = async (id) => (await api.call('GET', '/mounts/perms')).rows.find((r) => r.id === id)?.level

  await open(p)
  want((await ids()).length === 0, '一个 Agent 都没挂，不该列「外面能做什么」')
  // 这台机器开不了自动启动：灰着、点不动，说清楚为什么
  const autostart = p.locator('[data-autostart]')
  want(await autostart.getByRole('switch').isDisabled(), '开机自动启动：这里开不了，开关应该是灰的')
  await check(p, '外面能做什么-没挂载', ['开机自动启动面板', './install-service.sh install'])

  await p.locator('[data-mount="codex"]').getByRole('button', { name: '挂载', exact: true }).click()
  await row('demo.run').waitFor({ timeout: 8000 })
  // 出图那一组默认不勾：它的行不列
  want(
    (await ids()).join() === 'panel.read,panel.write,panel.tools,demo.read,demo.run',
    `挂上以后列的行不对：${await ids()}`,
  )
  await row('demo.run').scrollIntoViewIfNeeded()
  await check(p, '外面能做什么-默认', [
    '外面能做什么',
    '示例插件',
    '跑命令',
    '直接做',
    '先问我',
    '不许',
    '最多等 100 秒',
  ])
  want(await choice('demo.run', '先问我').isChecked(), '「跑命令」默认应该是先问我')
  want(
    (await p.getByRole('button', { name: '恢复默认', exact: true }).count()) === 1,
    '都是默认的时候不该有「恢复默认」',
  )

  // 改一行：马上存；只有改过的那一行多出「恢复默认」；重开页面还在
  await choice('demo.run', '不许').click()
  await api.waitFor(async () => (await saved('demo.run')) === 'deny', { label: '改成不许以后存下来' })
  await choice('demo.read', '先问我').click()
  await api.waitFor(async () => (await saved('demo.read')) === 'ask', { label: '改成先问以后存下来' })
  await open(p)
  await row('demo.run').scrollIntoViewIfNeeded()
  want(await choice('demo.run', '不许').isChecked(), '重开页面后「跑命令」应该还是不许')
  const back = (id) => row(id).getByRole('button', { name: '恢复默认', exact: true })
  want(
    (await back('demo.run').count()) === 1 && (await back('panel.read').count()) === 0,
    '「恢复默认」只出现在改过的行',
  )
  await check(p, '外面能做什么-改过', ['恢复默认'])
  await back('demo.run').click()
  await api.waitFor(async () => (await saved('demo.run')) === 'ask', { label: '恢复默认以后存下来' })
  want(await choice('demo.run', '先问我').isChecked(), '恢复默认后应该回到先问我')
  want((await back('demo.run').count()) === 0, '回到默认以后「恢复默认」应该收起来')

  // 勾选变了，行跟着变：取消示例工具、勾上出图
  const cell = (name) => p.getByRole('checkbox', { name: `${name} · Codex`, exact: true })
  await cell('示例工具').click()
  await row('demo.run').waitFor({ state: 'detached', timeout: 8000 })
  // 出图那一类一项都没勾，默认是收着的
  await p.locator('[data-pick-group="image"] button[aria-expanded="false"]').first().click()
  await cell('示例出图').click()
  await row('demo.render').waitFor({ timeout: 8000 })
  want(await choice('demo.render', '不许').isChecked(), '「出图」默认是不许')
  want(!(await ids()).includes('demo.read'), '没有一个 Agent 勾着的，它的行不该还在')
  await cell('示例工具').click()
  await row('demo.run').waitFor({ timeout: 8000 })
  want(await choice('demo.read', '先问我').isChecked(), '取消又勾回来：改过的那一档应该还在')

  // 手机：说明和三个选项都放得下，点得到
  await p.setViewportSize({ width: 390, height: 844 })
  await row('demo.run').scrollIntoViewIfNeeded()
  await check(p, '外面能做什么-手机', ['外面能做什么', '跑命令'])
  for (const id of await ids()) {
    const r = await row(id).evaluate((el) => {
      const own = el.getBoundingClientRect()
      const inside = [...el.querySelectorAll('[role="radio"], button')].map((x) => x.getBoundingClientRect())
      return inside.every((b) => b.left >= own.left - 1 && b.right <= own.right + 1) && own.right <= innerWidth + 1
    })
    want(r, `手机：「${id}」那一行的选项超出了屏幕`)
  }
  await choice('demo.render', '先问我').click()
  await api.waitFor(async () => (await saved('demo.render')) === 'ask', { label: '手机上改的也存下来' })

  // 全部卸下：整段收起来
  await api.call('POST', '/mounts/unmount-all')
  await p.locator('[data-perm]').first().waitFor({ state: 'detached', timeout: 8000 })
})
