/**
 * 端到端测试分片：全局花费上限（设计稿 4 期）——走供应商的花到上限就停下、再发消息也不跑，用账号登录跑的不受影响；
 * 调高上限后能接着做
 *
 * 和其他分片并行跑：每个分片自己有临时数据目录、假 CLI 日志、端口和服务（见 harness.mjs），
 * 互不影响。总入口 scripts/e2e.mjs 并行跑全部分片并汇总。
 */
import assert from 'node:assert/strict'
import { runShard } from './harness.mjs'

await runShard('全局花费上限', async (api) => {
  const { call, waitFor, calls, step, setupBase } = api
  const { project } = await setupBase()
  const get = (id) => call('GET', `/tasks/${id}`)
  const open = (prompt, extra) =>
    call('POST', '/tasks', { projectId: project.id, mode: 'chat', agentId: '', askUser: false, prompt, ...extra })
  const paid = { cli: '', model: 'jia::deepseek-flash' }
  const said = (t) => JSON.stringify(t.messages.map((m) => [m.role, m.text.slice(0, 60)]))
  const capLines = (t) => t.messages.filter((m) => m.role === 'system' && /全局上限/.test(m.text))
  const started = (mark) => calls().filter((c) => c.input?.includes(mark))
  const idle = (id, label) =>
    waitFor(
      async () => {
        const t = await get(id)
        return !t.working && t.status !== 'running' ? t : undefined
      },
      { label, timeout: 40000 },
    )

  // 单价按人民币自己填（盖过面板带的官方价）：假 Claude 一轮 25530 输入（命中缓存的没填价，按输入价算），约 ¥2.55
  await call('PATCH', '/settings', {
    apis: [
      {
        id: 'jia',
        name: '甲家',
        apiKey: 'sk-xxxx',
        protocol: 'anthropic',
        // 本机没人听的端口：假 CLI 不连它，面板自己的小活（起标题）连不上，也不往外发
        baseUrl: 'http://127.0.0.1:9/jia',
        models: ['deepseek-flash'],
      },
    ],
    spend: { cap: 2, period: 'month', currency: 'CNY' },
  })
  await call('PUT', '/model-catalog/price', {
    vendor: 'deepseek',
    id: 'deepseek-flash',
    price: { input: 100, output: 0, currency: 'CNY' },
  })

  // ---- 到上限：走供应商的停下，用账号的照跑 ----
  // 慢的这个在等模型，还没花钱；钱是另一个对话花掉的，所以停的是「所有走供应商的」，不只是花超的那一个
  const slow = await open('SLOW_LONG 甲家慢慢做', paid)
  const own = await open('SLOW 账号慢慢做', { cli: 'claude', model: '' })
  await waitFor(() => started('甲家慢慢做').length && started('账号慢慢做').length, {
    label: '两个都跑起来',
    timeout: 20000,
  })
  const quick = await open('甲家快快做', paid)
  const stopped = await waitFor(
    async () => {
      const t = await get(slow.id)
      return t.status === 'stopped' ? t : undefined
    },
    { label: '花到上限后，还在跑的走供应商的停下', timeout: 25000 },
  )
  assert.equal(stopped.stopReason, 'budget')
  assert.equal(capLines(stopped).length, 1, said(stopped))
  assert.match(capLines(stopped)[0].text, /全局上限 ¥2/)
  await idle(quick.id, '花超的那个也停下了')
  const spend = await call('GET', '/usage/spend')
  assert.equal(spend.level, 'over')
  assert.ok(spend.spent > 2 && spend.spent < 3, `按填的单价记进账本：${spend.spent}`)
  const ownDone = await idle(own.id, '用账号的跑完')
  assert.equal(ownDone.status, 'done', said(ownDone))
  assert.equal(capLines(ownDone).length, 0, said(ownDone))
  step('花到全局上限：走供应商的都停下、各写一行为什么，用账号登录跑的照常做完')

  // ---- 再发消息被拦 ----
  await call('POST', `/tasks/${slow.id}/messages`, { text: '到上限了再问一句' })
  await waitFor(async () => capLines(await get(slow.id)).length > 1, { label: '说明为什么不跑', timeout: 20000 })
  await idle(slow.id, '被拦下的这一轮收尾')
  assert.equal(started('到上限了再问一句').length, 0, '没有起 CLI')
  assert.equal((await call('GET', '/usage/spend')).spent, spend.spent, '没有再花钱')
  step('到上限后再发消息：不起 CLI，对话里写明花了多少、去哪里调')

  // ---- 调高上限后能继续 ----
  await call('PATCH', '/settings', { spend: { cap: 100 } })
  assert.equal((await call('GET', '/usage/spend')).level, 'ok')
  await call('POST', `/tasks/${slow.id}/messages`, { text: '调高了接着做' })
  await waitFor(() => started('调高了接着做').length, { label: '调高上限后跑起来', timeout: 20000 })
  const again = await idle(slow.id, '调高上限后这一轮做完')
  assert.equal(again.status, 'done', said(again))
  assert.ok((await call('GET', '/usage/spend')).spent > spend.spent, '接着记账')
  step('调高全局上限：再发消息照常跑完，接着记账')
})
