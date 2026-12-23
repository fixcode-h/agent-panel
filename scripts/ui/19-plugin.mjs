/**
 * 界面检查分片：插件接到面板上的地方，装一个现写的小插件点一遍。
 * - 对话右栏的插件页签点「带进对话」（useToChat）：已经打开的输入框马上看得见，用户正写的不丢，再打字、刷新都还在，发得出去；
 *   以前只写草稿存储，输入框不动，再打一个字就把接上去的冲掉（2026-12-23）；
 * - 插件登记的后台任务取消失败：弹中文原因，还能再点一次取消。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { runRealShard } from './harness.mjs'
import { seedDemo } from './seed/load.mjs'
import { CART_CONVERSATION } from './task-page.mjs'

const MANIFEST = { id: 'ui-tab', name: '页签插件', version: '1.0.0', api: 8, server: 'server.mjs', web: 'web.js' }

const WEB = `export default (host) => {
  const { createElement: h } = host.React
  const Panel = ({ task }) => {
    const toChat = host.hooks.useToChat()
    const send = (taskId, text) => toChat({ projectId: task.projectId, taskId, text })
    return h('div', { style: { padding: 12, display: 'flex', gap: 8 } },
      h(host.ui.Button, { onClick: () => send(task.id, '节点 A 的说明\\n第二行') }, '带进对话'),
      h(host.ui.Button, { onClick: () => send(undefined, '节点 B 的说明') }, '带进新对话'))
  }
  return { taskTabs: [{ id: 'nodes', label: '节点表', icon: () => null, when: () => true, home: true, Panel }] }
}
`

// 第一次停不下来（抛错），第二次才停得掉
const SERVER = `export default () => {
  const { startJob } = globalThis.__agentPanelServer.modules['server/jobs/registry']
  return {
    fetch: () => {
      let tries = 0
      const job = startJob({
        source: 'ui-tab', kind: 'build', title: '编译节点表',
        cancel: () => { if (!tries++) throw new Error('结束不了进程 4242'); job.end(false) },
      })
      return Response.json({ id: job.id })
    },
  }
}
`

await runRealShard(import.meta.filename, async ({ base, page, check, errors, settle, api }) => {
  await seedDemo(api)
  const dir = path.join(api.tmp, 'ui-tab')
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(MANIFEST))
  writeFileSync(path.join(dir, 'web.js'), WEB)
  writeFileSync(path.join(dir, 'server.mjs'), SERVER)
  const { token } = await api.call('POST', '/plugins/install/dir', { dir })
  await api.call('POST', '/plugins/install/confirm', { token })
  await api.call('PUT', '/plugins/ui-tab', { enabled: true })

  const cart = (await api.call('GET', '/tasks')).find((x) => x.title.startsWith(CART_CONVERSATION))
  const made = await api.call('POST', '/tasks', {
    projectId: cart.projectId,
    mode: 'agent',
    agentId: cart.agentId,
    prompt: '看一下',
  })
  const task = await api.waitDone(made.id)
  const p = await page({ width: 1440, height: 900 })
  await p.goto(`${base}#/projects/${encodeURIComponent(task.projectId)}/${encodeURIComponent(task.id)}`)
  const input = p.locator('#follow-up')
  await input.waitFor({ timeout: 10000 })
  /** 输入框里现在的字（行尾空白不算） */
  const typed = async () => (await input.innerText()).replace(/\n+/g, '\n').trim()
  const expectText = async (want, label) => {
    const until = Date.now() + 3000
    let got = await typed()
    while (got !== want && Date.now() < until) {
      await p.waitForTimeout(50)
      got = await typed()
    }
    if (got !== want) errors.push(`${label}：输入框里应该是 ${JSON.stringify(want)}，实际 ${JSON.stringify(got)}`)
  }

  const tab = () => p.getByRole('tab', { name: '节点表', exact: true }).click()
  await tab()
  await input.click()
  await p.keyboard.type('先看这个')
  await p.getByRole('button', { name: '带进对话', exact: true }).click()
  await expectText('先看这个\n节点 A 的说明\n第二行', '带进对话')
  // 光标在末尾：接着打字不用再点输入框
  await p.keyboard.type('，帮我改')
  await expectText('先看这个\n节点 A 的说明\n第二行，帮我改', '带进对话后接着打字')
  await check(p, '插件页签-带进对话', ['节点表', '节点 A 的说明'])
  await p.reload()
  await input.waitFor({ timeout: 10000 })
  await expectText('先看这个\n节点 A 的说明\n第二行，帮我改', '刷新后')
  await input.click()
  await p.keyboard.press('Enter')
  const sent = await api
    .waitFor(
      async () => (await api.call('GET', `/tasks/${task.id}`)).messages.find((m) => m.text.includes('帮我改')) ?? null,
      { label: '带进对话的内容发出去', timeout: 10000 },
    )
    .catch(() => null)
  if (sent?.text.trim() !== '先看这个\n\n节点 A 的说明\n第二行，帮我改')
    errors.push(`带进对话：发出去的内容不对（${JSON.stringify(sent?.text)}）`)
  await expectText('', '发出去以后')

  // 没指定对话：放进项目的新建输入框
  await tab()
  await p.getByRole('button', { name: '带进新对话', exact: true }).click()
  await check(p, '插件页签-带进新对话', ['节点 B 的说明'])

  // 后台任务：第一次取消出错，弹中文、还能再点
  const { id } = await api.call('POST', '/plugins/ui-tab/api/job', {})
  const status = async () => (await api.call('GET', '/bg-jobs')).jobs.find((j) => j.id === id)
  await p.getByText('编译节点表', { exact: false }).first().click()
  const dlg = p.getByRole('dialog')
  const cancel = dlg.getByRole('button', { name: '取消', exact: true })
  await cancel.click()
  await check(p, '后台任务-取消失败', ['没能取消，可以再试一次：结束不了进程 4242'])
  const st = await status()
  if (st?.status !== 'running' || !st.cancelable)
    errors.push(`后台任务：取消失败后应该还在跑、还能取消（${JSON.stringify(st)}）`)
  await cancel.click({ timeout: 3000 }).catch(() => errors.push('后台任务：取消失败后没有取消按钮了'))
  await settle(p)
  if ((await status())?.status !== 'canceled') errors.push('后台任务：第二次取消没有停掉')
  await check(p, '后台任务-已取消', ['已取消'])
})
