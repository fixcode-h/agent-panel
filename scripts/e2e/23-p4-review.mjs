/**
 * 端到端测试分片：P4 项目里评审之后改没改过，决定要不要再评（ADR 0112「给增量评审留的接口」）——又改了接着上次评审看那一处、
 * 没再改直接收尾、命令行改的说得清看不看得到增量；用户点「审查改动」也走这条路。
 * git 项目同样的流程在 21-review-delta；真的 p4d 和假 CLI 怎么搭见 ./p4-project.mjs。
 *
 * 本机没有 p4d 时整片跳过、汇总里写明没测；要测：npm run test:p4 -- --install。
 */
import assert from 'node:assert/strict'
import { runP4Shard } from './p4-project.mjs'

await runP4Shard('P4 评审只看增量', async (api) => {
  const { call, calls, sleep, waitFor, waitTask, step, me, project, script, turn, say, allOk, clean, agent } = api
  const get = (id) => call('GET', `/tasks/${id}`)
  /** 停稳了：评审的结果推回来会再开一轮，这时发消息就成了插话 */
  const settled = async (id) => {
    for (let still = 0; still < 5;) {
      const t = await get(id)
      still = t.working || t.status === 'running' ? 0 : still + 1
      await sleep(300)
    }
    return get(id)
  }
  const reviews = (t) => t.steps.filter((s) => s.slot === 'sub' && s.title.startsWith('评审'))
  /** 评审收到的提示词里「要评审的改动」那一节；第 n 次评审收到的 */
  const letters = (from) =>
    calls()
      .slice(from)
      .filter((c) => c.input.includes('## 要评审的改动'))
      .map((c) => c.input.slice(c.input.indexOf('## 要评审的改动')))
  const plan = (status) => ({
    panel: 'set_plan',
    args: {
      steps: [
        { title: '改数值', status: 'done' },
        { title: '评审本次改动', status, review: true },
      ],
    },
  })
  const review = (over) => ({
    panel: 'spawn_agents',
    args: { tasks: [{ title: '评审改动', instructions: '只看这次改的 REVIEW_QUIET', ...over }] },
  })
  const first = review({ agent: '评审', review: { goal: '改数值', checks: 'npm test：通过' } })
  const split = { panel: 'p4_split_changelists', args: { descriptions: { 'C++': '改数值', Lua: '改数值' } } }
  const submit = {
    panel: 'submit_merge',
    args: { note: '改完了', tests: 'npm test 通过', handoff: { files: 'Hero.cpp — 改了数值' } },
  }
  const [cpp, header, lua] = ['Source/Hero.cpp', 'Source/Hero.h', 'Script/main.lua']
  const hp = me.read(`Game/${cpp}`).toString('latin1').replace('Hp = 100', 'Hp = 150')

  const top = await turn('父对话', [])
  /** 开一个共用目录的子对话做 steps；说一句再做几步 */
  const open = async (cli, steps) => {
    const s = script(steps)
    const base = { projectId: project.id, mode: 'chat', agentId: '', cli, parentTaskId: top.id }
    const { id } = await call('POST', '/tasks', { ...base, prompt: `改数值 ${s.mark}` })
    await waitFor(() => s.did().length === steps.length, { label: '子对话做完第一轮', timeout: 60000 })
    return { id, t: await settled(id), did: s.did() }
  }
  const go = async (id, label, steps) => {
    const s = script(steps)
    await call('POST', `/tasks/${id}/messages`, { text: `${label} ${s.mark}` })
    await waitFor(() => s.did().length === steps.length, { label, timeout: 60000 })
    return { did: s.did(), t: await settled(id) }
  }

  for (const cli of ['claude', 'codex']) {
    // ---- 评审通过 → 又改一处 → 只看那一处 → 通过 → 收尾 ----
    clean()
    let from = calls().length
    const a = await open(cli, [{ file: cpp, text: hp }, plan('waiting'), first])
    allOk(a.did)
    assert.equal(reviews(a.t)[0].submitted.verdict, 'pass')
    assert.match(letters(from)[0], /p4 diff，和工作区的 have 版本比[\s\S]*^\+int Hp = 150;$/m)
    from = calls().length
    const no = await go(a.id, '再加一个字段', [{ file: cpp, text: `${hp}int Mp = 50;\n` }, plan('done'), submit])
    assert.match(no.did[2].error, /出错/, '评审之后又改了，不能直接收')
    assert.match(no.did[2].output, /之后又改了 1 个文件.*Source\/Hero\.cpp/)
    const base = reviews(no.t)[0].id
    assert.ok(no.did[2].output.includes(`resume 写 "${base}"`), no.did[2].output)
    const back = no.t.plans.at(-1).steps.find((x) => x.review)
    assert.deepEqual([back.status, /又改了 Source\/Hero\.cpp/.test(back.note)], ['running', true], say(back))
    const again = await go(a.id, '派复看', [review({ title: '评审增量', resume: base })])
    allOk(again.did)
    assert.equal(reviews(again.t)[1].session, base, '接着上次评审的会话')
    const delta = letters(from).at(-1)
    assert.match(delta, /上一轮评审之后的增量[\s\S]*^\+int Mp = 50;$/m)
    assert.doesNotMatch(delta, /\+int Hp = 150/, '看过的那一处不当成新改的')

    // ---- 评审通过 → 没再改 → 直接收尾，父对话验收 ----
    // 跑构建留下的日志没 add 进 P4，不算又改了
    const end = await go(a.id, '没再改，收尾', [{ run: 'echo ok > build.log' }, split, plan('done'), submit])
    allOk(end.did)
    const closed = await waitTask(a.id, (t) => t.resolved, 60000)
    assert.equal(reviews(closed).length, 2, '没有多评一次')
    step(`${cli}：评审之后又改了一处，收尾被拦下、复看只收到那一处；没再改就直接收尾，父对话收下`)

    // ---- 评审之后命令行改了 ----
    clean()
    from = calls().length
    const b = await open(cli, [{ file: cpp, text: hp }, first])
    allOk(b.did)
    const cmd = await go(b.id, '用脚本改', [
      // 命令里看得出要动哪个文件的
      { run: `p4 edit ${lua} && sed -i "s/^return/-- sed\\nreturn/" ${lua}` },
      // 脚本自己拼出来的路径：一个评审过（看得到增量），一个没碰过（只知道改了）
      { run: 'f=Source/Hero; p4 edit $f.h; for x in cpp h; do echo "// gen" >> $f.$x; done' },
      submit,
    ])
    assert.match(cmd.did[2].output, /之后又改了 3 个文件/, say(cmd.did[2]))
    for (const f of [cpp, header, lua]) assert.ok(cmd.did[2].output.includes(f), `${f} ${cmd.did[2].output}`)
    allOk((await go(b.id, '派复看', [review({ title: '评审增量', resume: reviews(cmd.t)[0].id })])).did)
    const whole = letters(from).at(-1)
    assert.match(whole, /Source\/Hero\.cpp \| \+1 -0/)
    assert.match(whole, /Script\/main\.lua \| \+1 -0/)
    assert.match(whole, /Source\/Hero\.h（命令行改的，看不到改之前，差异里是整份）/)
    assert.match(whole, /看不到增量的几个，是整份[\s\S]*^\+\/\/ gen$/m)
    assert.doesNotMatch(whole, /\+int Hp = 150/)
    const fin = await go(b.id, '收尾', [split, plan('done'), submit])
    allOk(fin.did)
    await waitTask(b.id, (t) => t.resolved, 60000)
    step(`${cli}：评审之后用命令改的也算又改了，看得到增量的只给增量，看不到的写明原因给整份`)
  }

  // ---- 用户点「审查改动」：只用命令改过代码、更改清单是空的 ----
  clean()
  const from = calls().length
  // 没有角色的对话是直接用 CLI，审查走 CLI 自带的（只认 git），这里用有角色的
  const { id: coder } = await agent({ name: '写代码', cli: 'claude', instructions: '改代码。' })
  const s = script([{ run: `p4 edit ${cpp} && sed -i "s/Hp = 100/Hp = 300/" ${cpp}` }])
  const base = { projectId: project.id, mode: 'chat', agentId: coder, askUser: false }
  const { id } = await call('POST', '/tasks', { ...base, prompt: `用命令改 ${s.mark}` })
  await waitFor(() => s.did().length === 1, { label: '用命令改', timeout: 60000 })
  assert.deepEqual((await settled(id)).changes, [], '更改清单只记 CLI 报的写文件')
  await call('POST', `/tasks/${id}/review`, {})
  const got = await waitFor(() => letters(from)[0], { label: '派出评审', timeout: 60000 })
  assert.match(got, /^\+int Hp = 300;$/m)
  await settled(id)
  step('只用命令改过代码的对话点「审查改动」：评审收得到改了什么')

  // ---- 在右栏单独撤掉它，别的对话又改了同一个文件：没有可审的，不派评审 ----
  assert.match((await call('GET', `/tasks/${id}/diff?path=${cpp}`)).diff, /^\+int Hp = 300;$/m)
  assert.equal((await call('POST', `/tasks/${id}/revert`, { path: cpp })).ok, true)
  assert.deepEqual(me.opened(), {}, '签出也收回去了')
  const was = me.read(`Game/${cpp}`).toString('latin1')
  assert.match(was, /Hp = 100/)
  allOk((await turn('别的对话', [{ file: cpp, text: `${was}// other\n` }])).did)
  const sent = letters(from).length
  await assert.rejects(call('POST', `/tasks/${id}/review`, {}), /没有可审查的改动/)
  assert.equal(letters(from).length, sent)
  step('命令改的在右栏单独撤掉，别的对话又改了同一个文件：点「审查改动」照实说没有可审的，不派评审')
})
