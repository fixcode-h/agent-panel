/**
 * 端到端测试分片：停就是停（2026-12-23 复查 V1-1、V1-4）——用户放行 / 关掉「没做完不收尾」以后面板不再推，
 * 到用量上限停下的对话不被后台命令的结果又叫起来
 *
 * 和其他分片并行跑：每个分片自己有临时数据目录、假 CLI 日志、端口和服务（见 harness.mjs），
 * 互不影响。总入口 scripts/e2e.mjs 并行跑全部分片并汇总。
 */
import assert from 'node:assert/strict'
import { runShard } from './harness.mjs'

await runShard('停就是停', async (api) => {
  const { call, sleep, waitFor, calls, step, setupBase, log, readLog } = api
  const { project } = await setupBase()
  const get = (id) => call('GET', `/tasks/${id}`)
  const open = (prompt, cli = 'claude') =>
    call('POST', '/tasks', { projectId: project.id, mode: 'chat', agentId: '', cli, askUser: false, prompt })
  /** 面板推它接着做的次数：结束前钩子拦的 + 一轮结束后另开一轮推的 */
  const pushes = (t) => t.messages.filter((m) => m.panel === 'hook' || m.panel === 'nudge').length
  const lines = (t, re) => t.messages.filter((m) => m.role === 'system' && !m.panel && re.test(m.text))
  const said = (t) => JSON.stringify(t.messages.map((m) => [m.role, m.panel ?? '', m.text.slice(0, 40)]))
  /** 这一轮说完了、停稳了 */
  const idle = (id, label) =>
    waitFor(
      async () => {
        const t = await get(id)
        return !t.working && t.status !== 'running' ? t : undefined
      },
      { label, timeout: 20000 },
    )
  // 一轮结束后的提醒过两秒才发：等得比它久，才能说「没再推」
  const settle = () => sleep(5000)

  // ---- 放行以后不再推 ----
  // 计划做到一半就停：钩子拦满 3 次放行、留警告。用户说先停，Agent 请用户放行，用户点允许
  const a = await open('HOOK_MODE PLAN_STALL 计划做一半就停')
  await waitFor(async () => lines(await get(a.id), /它都没动手/).length, { label: '拦满 3 次留警告', timeout: 20000 })
  const before = pushes(await get(a.id))
  assert.equal(before, 3)
  // request_override 收在 more_tools 里（工具列表里没有它）
  const args = { gate: 'keep-going', reason: '用户说先停在这里' }
  const ask = [{ tool: 'more_tools', args: { name: 'request_override', arguments: args } }]
  await call('POST', `/tasks/${a.id}/messages`, {
    text: `先停在这里 HOOK_MODE FAKE_EMPTY PLUGIN_TRY:${JSON.stringify(ask)}`,
  })
  const req = await waitFor(async () => (await get(a.id)).requests[0], { label: '放行卡弹出来', timeout: 20000 })
  assert.match(req.detail, /放行到你下一次发话/)
  await call('POST', `/tasks/${a.id}/requests/${req.id}`, { allow: true })
  await idle(a.id, '放行后这一轮结束')
  const starts = calls().length
  await settle()
  let t = await get(a.id)
  assert.equal(pushes(t), before, `放行之后又被推了：${said(t)}`)
  assert.equal(calls().length, starts, '没有另开一轮')
  assert.equal(lines(t, /按你的放行停在这里/).length, 1, said(t))
  step('放行「没做完不收尾」以后：计划没做完也不再拦、不再推，对话里留一行说明')
  // 用户再发话：放行到头，照常拦
  await call('POST', `/tasks/${a.id}/messages`, { text: '接着做 HOOK_MODE FAKE_EMPTY' })
  await waitFor(async () => pushes(await get(a.id)) > before, { label: '用户再发话后又开始拦', timeout: 20000 })
  await idle(a.id, '这一轮结束')
  step('用户再发话：「放行这一次」到头，又照常拦')

  // ---- 设置里关掉 ----
  await call('PUT', '/hooks/builtins/keep-going', { on: false })
  const n0 = calls().length
  const b = await open('HOOK_MODE PLAN_STALL 关掉以后计划做一半就停')
  await idle(b.id, '关掉开关时这一轮结束')
  await settle()
  t = await get(b.id)
  assert.equal(pushes(t), 0, said(t))
  assert.equal(calls().length - n0, 1, '只起了一次 CLI')
  assert.equal(lines(t, /「没做完不收尾」关着/).length, 1, said(t))
  await call('PUT', '/hooks/builtins/keep-going', { on: true })
  step('关掉「没做完不收尾」：只起一次 CLI，对话里说明是开关关着')

  // ---- 到用量上限停下后，后台命令跑完不把它叫起来 ----
  const budget = async (tokens) => {
    const p = (await call('GET', '/projects')).find((x) => x.id === project.id)
    await call('PUT', `/projects/${project.id}`, { ...p, budget: { tokens, costUsd: 0 } })
  }
  await budget(1)
  const c = await open('BG_LONG 跑一条慢命令')
  await idle(c.id, '到上限停下')
  const n1 = calls().length
  const kept = await waitFor(
    async () => {
      const x = await get(c.id)
      return x.messages.some((m) => m.panel === 'background' && /慢测试/.test(m.text)) ? x : undefined
    },
    { label: '后台命令的结果记进对话', timeout: 20000 },
  )
  await settle()
  t = await get(c.id)
  assert.equal(calls().length, n1, `到上限停下的对话又被叫起来：${said(t)}`)
  assert.equal(t.status, kept.status)
  // 用户发话：Agent 看得到停着时收到的结果
  await budget(0)
  await call('POST', `/tasks/${c.id}/messages`, { text: '命令跑得怎么样' })
  await waitFor(() => calls().length > n1, { label: '用户发话后接着做', timeout: 20000 })
  const input = calls().at(-1).input
  assert.match(input, /命令跑得怎么样/)
  assert.match(input, /停着的时候收到的[\s\S]*慢测试/, input.slice(0, 600))
  await idle(c.id, '用户发话的这一轮结束')
  step('到用量上限停下：后台命令跑完只记进对话，不再叫起来；用户发话时 Agent 看得到结果')

  // ---- 停着时收到的，预热过的 CLI 也要看得到 ----
  // 预热先把 CLI 启动好、停在等下一句，用户的话交给同一个进程：这条路不走「开新的一轮」，收件箱要在交这句话时取
  await budget(1)
  const d = await open('BG_LONG 跑一条慢命令', 'commandcode')
  await idle(d.id, '到上限停下（预热用）')
  await waitFor(async () => (await get(d.id)).messages.some((m) => m.panel === 'background' && /慢测试/.test(m.text)), {
    label: '后台命令的结果记进对话（预热用）',
    timeout: 20000,
  })
  await budget(0)
  await call('POST', `/tasks/${d.id}/prewarm`, {})
  await waitFor(async () => (await get(d.id)).awaitingUser, { label: '预热完停在等下一句', timeout: 20000 })
  await call('POST', `/tasks/${d.id}/messages`, { text: '预热后问命令结果' })
  const got = await waitFor(() => readLog(log + '.wait').find((x) => /预热后问命令结果/.test(x.got))?.got, {
    label: '这句话交给了预热的 CLI',
    timeout: 20000,
  })
  assert.match(got, /停着的时候收到的[\s\S]*慢测试/, got.slice(0, 600))
  step('预热过的 CLI：用户发话时同样看得到停着时收到的结果')
})
