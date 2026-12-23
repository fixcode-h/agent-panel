/**
 * 端到端测试分片：父对话看得到子对话走到哪一步（报告 B6）——用户在子对话里点了确认，父对话按旧状态提的问题先交回去，
 * 写给子对话的信带着它现在的阶段
 *
 * 和其他分片并行跑：每个分片自己有临时数据目录、假 CLI 日志、端口和服务（见 harness.mjs），
 * 互不影响。总入口 scripts/e2e.mjs 并行跑全部分片并汇总。
 */
import assert from 'node:assert/strict'
import { runShard } from './harness.mjs'

await runShard('子对话进度', async (api) => {
  const { call, sleep, waitFor, waitDone, step, setupBase, log, readLog } = api
  const { project, B, agent } = await setupBase()
  // 父对话：能分派子对话，提问走 Claude Code 的提问协议
  const lead = await agent({ name: '统筹', cli: 'claude', instructions: '分派子对话。', canDelegate: true })
  const get = (id) => call('GET', `/tasks/${id}`)
  /** 两边都停稳了：子对话做完会把父对话叫起来处理汇报，这时再发消息就成了插话 */
  const settled = async (...ids) => {
    for (let still = 0; still < 5;) {
      const busy = (await Promise.all(ids.map(get))).some((t) => t.working || t.status === 'running')
      still = busy ? 0 : still + 1
      await sleep(400)
    }
  }
  const open = (over) => call('POST', '/tasks', { projectId: project.id, mode: 'chat', agentId: B.id, ...over })

  // ---- 父对话手上的子对话阶段是新的 ----
  const top = await waitDone((await open({ agentId: lead.id, prompt: '父对话等 bug', askUser: true })).id, 20000)
  const kid = await waitDone((await open({ parentTaskId: top.id, prompt: '子对话先做点别的' })).id, 20000)
  await settled(top.id, kid.id)
  await call('POST', `/tasks/${kid.id}/messages`, { text: '/bug 角标偶尔不刷新' })
  await waitDone(kid.id, 20000)
  await settled(top.id, kid.id)
  const report = {
    symptom: '角标偶尔不刷新',
    gist: '数量按旧值算，少加了一次',
    repro: 'npm test -- badge.test.ts：并发更新用例失败',
    location: 'src/badge.ts:12 setCount',
    stack: [
      { id: 'S1', file: 'src/badge.ts', fn: 'setCount' },
      { id: 'S2', parent: 'S1', role: 'fault', file: 'src/badge.ts', fn: '读旧快照' },
    ],
    evidence: '日志「[badge] stale 3」← badge.ts:14 读的是旧快照',
    rootCause: 'setCount 读的是渲染前的快照',
    confirmed: true,
    excluded: '接口返回慢：日志里 50ms 就回来了',
    level: 'quick',
    attribution: {
      category: 'recent',
      change: 'a1b2c3',
      author: '某人',
      date: '2026-10-30',
      title: '读快照',
      how: 'blame',
    },
    rating: { tier: 'mid', percent: 90, why: '并发更新没用函数式写法' },
  }
  await call('POST', `/tasks/${kid.id}/messages`, {
    text: `UPDATE_BUG_CASE:${JSON.stringify(report)}\nSUBMIT_DIAGNOSIS:{"phase":"cause"}`,
  })
  const pending = () => get(kid.id).then((x) => (x.bug?.diagnoses?.at(-1)?.status === 'pending' ? x : undefined))
  await waitFor(pending, { label: '根因在等用户确认', timeout: 20000 })
  await waitDone(kid.id, 20000)
  await settled(top.id, kid.id)

  // 父对话这一轮开始时根因还没确认；它先请求确认一条命令（ASK 的第一步），用户趁这时去子对话里点了确认
  await call('POST', `/tasks/${top.id}/messages`, { text: '列个选项问我 ASK' })
  const bash = await waitFor(async () => (await get(top.id)).requests[0], { label: '父对话的命令确认', timeout: 20000 })
  const asks = readLog(log + '.ask').length
  await call('POST', `/tasks/${kid.id}/diagnosis/1`, { approve: true, notes: [], overall: '' })
  await waitDone(kid.id, 20000)
  await call('POST', `/tasks/${top.id}/requests/${bash.id}`, { allow: true })
  const answers = await waitFor(() => readLog(log + '.ask')[asks], { label: '提问有了回话', timeout: 20000 })
  const back = JSON.stringify(answers.at(-1))
  assert.match(back, /这个问题还没有交给用户/)
  assert.match(back, /诊断第 1 版（根因）：用户已确认根因，还没确认修复方案、修复/)
  const asked = await waitDone(top.id, 20000)
  assert.equal(asked.requests.length, 0, '过时的问题没有弹给用户')
  step('用户刚在子对话里点了确认，父对话按旧状态提的问题先交回去，写明现在的阶段')

  // 写给子对话的信：带上它现在的阶段，没变就不再带
  const send = (message) =>
    call('POST', `/tasks/${top.id}/messages`, {
      text: `转达 PLUGIN_TRY:${JSON.stringify([{ tool: 'send_to_conversation', args: { id: kid.id, message } }])}`,
    })
  const letter = (text) =>
    waitFor(async () => (await get(kid.id)).messages.find((m) => m.text.startsWith(text))?.text, {
      label: `子对话收到「${text}」`,
      timeout: 20000,
    })
  await send('根因确认了就出方案')
  assert.match(await letter('根因确认了就出方案'), /（面板附：你现在的阶段是：诊断第 1 版（根因）：用户已确认根因/)
  await settled(top.id, kid.id)
  await send('方案里写上回归用例')
  assert.equal(await letter('方案里写上回归用例'), '方案里写上回归用例')
  step('父对话写给子对话的信末尾带它现在的阶段，没变就不再带')
  await call('DELETE', `/tasks/${top.id}`)
})
