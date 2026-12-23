/**
 * 端到端测试分片：评审之后改没改过决定要不要再评（报告 B5）——又改了要接着上次评审看增量、没改就直接收尾、
 * 换了一份新计划也不用从头评
 *
 * 和其他分片并行跑：每个分片自己有临时数据目录、假 CLI 日志、端口和服务（见 harness.mjs），
 * 互不影响。总入口 scripts/e2e.mjs 并行跑全部分片并汇总。
 */
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { clearCliOutputs } from '../fake-cli/outputs.mjs'
import { runShard } from './harness.mjs'

await runShard(
  '评审只看增量',
  async (api) => {
    const { call, sleep, waitFor, waitDone, step, setupBase, log, readLog, git } = api
    const { project, B, agent } = await setupBase()
    const { id: _id, createdAt: _c, updatedAt: _u, ...projectInput } = project
    await call('PUT', `/projects/${project.id}`, { ...projectInput, childIsolation: 'worktree' })
    const coder = await agent({ name: '写代码', cli: 'claude', instructions: '改代码。', canDelegate: true })
    const get = (id) => call('GET', `/tasks/${id}`)
    /** 停稳了：评审的结果推回来会再开一轮，这时发消息就成了插话 */
    const settled = async (id) => {
      for (let still = 0; still < 5;) {
        const t = await get(id)
        still = t.working || t.status === 'running' ? 0 : still + 1
        await sleep(400)
      }
      return get(id)
    }
    const open = (over) => call('POST', '/tasks', { projectId: project.id, mode: 'chat', ...over })
    const top = await waitDone((await open({ agentId: B.id, prompt: '父对话' })).id, 20000)
    const made = await open({ agentId: coder.id, parentTaskId: top.id, prompt: 'BEGIN_EDIT 改一处逻辑' })
    const wt = await waitFor(
      async () => {
        const dir = (await get(made.id)).worktree?.path
        return dir && readLog(log).some((c) => c.cwd === dir) ? dir : null
      },
      { label: '子对话进了独立分支', timeout: 40000 },
    )
    await settled(made.id)

    /** 让子对话按顺序调这几个面板工具，返回各自的结果 */
    const tools = async (note, list) => {
      const before = readLog(log + '.plugin').length
      await call('POST', `/tasks/${made.id}/messages`, { text: `${note} PLUGIN_TRY:${JSON.stringify(list)}` })
      await waitFor(() => readLog(log + '.plugin').length >= before + list.length, { label: note, timeout: 40000 })
      return { got: readLog(log + '.plugin').slice(before), task: await settled(made.id) }
    }
    const reviews = (t) => t.steps.filter((s) => s.slot === 'sub' && s.title.startsWith('评审'))
    const plan = (status) => ({
      tool: 'set_plan',
      args: {
        steps: [
          { title: '改逻辑', status: 'done' },
          { title: '评审本次改动', status, review: true },
        ],
      },
    })
    const submit = {
      tool: 'submit_merge',
      args: { note: '改完了', tests: 'npm test 通过', handoff: { files: 'logic.ts — 改了判断' } },
    }

    writeFileSync(path.join(wt, 'logic.ts'), 'export const a = 1\n')
    const brief = { goal: '改 logic.ts 的判断', checks: 'npm test：通过' }
    const first = await tools('派评审', [
      plan('waiting'),
      {
        tool: 'spawn_agents',
        args: { tasks: [{ agent: '评审', title: '评审改动', instructions: 'REVIEW_QUIET', review: brief }] },
      },
    ])
    assert.ok(
      first.got.every((x) => !x.isError),
      JSON.stringify(first.got),
    )
    assert.equal(reviews(first.task)[0].submitted.verdict, 'pass')

    // ---- 评审通过之后又改了逻辑：以前直接就收了 ----
    writeFileSync(path.join(wt, 'extra.ts'), 'export const b = 2\n')
    const no = await tools('改完请收尾', [plan('done'), submit])
    assert.equal(no.got[1].isError, true, '评审之后又改了逻辑，不能直接收')
    assert.match(no.got[1].text, /之后又改了 1 个文件.*extra\.ts/)
    const base = reviews(no.task)[0].id
    assert.ok(no.got[1].text.includes(`resume 写 "${base}"`), '点名接着哪一次评审')
    const reopened = no.task.plans.at(-1).steps.find((s) => s.review)
    assert.equal(reopened.status, 'running', '计划面板上评审那一步跟着退回进行中')
    assert.match(reopened.note, /评审之后又改了 extra\.ts/)
    step('评审通过之后又改了逻辑：收尾被拦下，点名改了哪个文件，计划里的评审退回进行中')

    // ---- 接着上次评审只看增量 ----
    const again = await tools('派复看', [
      {
        tool: 'spawn_agents',
        args: { tasks: [{ title: '评审增量', instructions: '补了一个常量 REVIEW_QUIET', resume: base }] },
      },
    ])
    assert.equal(again.got[0].isError, false, again.got[0].text)
    const second = reviews(again.task)[1]
    assert.equal(second.session, base, '接着上次评审的会话，不另起一个')
    const seen = readLog(log)
      .filter((c) => (c.input ?? '').includes('上一轮评审之后的增量'))
      .at(-1)
    assert.ok(seen, '评审收到的是增量')
    assert.match(seen.input, /extra\.ts/)
    assert.doesNotMatch(seen.input.split('改动文件：').at(-1), /logic\.ts/, '看过的不再带一遍')
    const sid = again.task.sessions[base]
    assert.ok(sid && seen.args.includes(sid), 'CLI 续接的是上次评审的那个会话')
    // 已经照着去复看了：退回时写的「又改了…要接着看」不能还挂着，不然计划面板一直标着要修、每轮提示都叫它再派一次
    const watched = again.task.plans.at(-1).steps.find((s) => s.review)
    assert.equal(watched.status, 'running', '拿回结论后由它自己标完成')
    assert.equal(watched.note, '')
    step('复看接着上次评审的会话，只收到评审之后改的那个文件')

    // ---- 没再改：换了一份新计划，直接收尾，不再要求评审 ----
    clearCliOutputs(project.path)
    const ok = await tools('换计划再收尾', [
      { tool: 'finish_plan', args: { summary: '改完并评审过' } },
      {
        tool: 'set_plan',
        args: {
          steps: [
            { title: '跑完整测试', status: 'done' },
            { title: '评审本次改动', status: 'pending', review: true },
          ],
        },
      },
      submit,
    ])
    assert.equal(ok.got[2].isError, false, ok.got[2].text)
    const closed = await waitFor(
      async () => {
        const t = await get(made.id)
        return t.worktree?.state === 'merged' ? t : null
      },
      { label: '父对话合回', timeout: 30000 },
    )
    assert.equal(reviews(closed).length, 2, '换计划没有多评一次')
    const last = closed.plans.at(-1).steps.find((s) => s.review)
    assert.equal(last.status, 'done', '新计划里那条评审不会一直挂着没做')
    assert.match(last.note, /没再改过文件/)
    step('评审之后没再改：换了新计划也直接收尾，新计划里的评审步骤由面板标完成')

    // ---- 用户点「审查改动」：协调器派一次评审，意见带编号，逐条请用户定 ----
    const review = (id, body = {}) => call('POST', `/tasks/${id}/review`, body)
    // 做完、已经合回去的子对话：独立分支的目录回收了，再开一轮时分支重建、改动从头算，以前评审只收到「没有改动」
    assert.deepEqual(
      closed.changes.map((x) => x.path),
      ['claude-output.txt'],
    )
    await review(made.id)
    const late = await waitFor(
      () => readLog(log).find((c) => (c.input ?? '').includes(`相对「${closed.baseRef}」的改动`)),
      { label: '合回去的子对话派出评审', timeout: 40000 },
    )
    assert.match(late.input.split('改动文件：')[1] ?? '', /claude-output\.txt/, '评审收到的是它合回去的那些改动')
    const waits = async () =>
      (await get(top.id)).plans
        .at(-1)
        .steps.flatMap((x) => x.waits.filter((w) => w.ref === made.id).map((w) => w.state))
    assert.deepEqual(await waits(), ['ok', 'waiting'], '父对话的计划里重新挂上等它')
    await settled(made.id)
    await waitFor(async () => (await waits()).join() === 'ok,ok', {
      label: '没有新改动：自己收口、父对话收到',
      timeout: 30000,
    })
    step('已经合回去的子对话点审查改动：评审收得到它合回去的改动，父对话知道它又动起来了')

    const boss = await open({ agentId: coder.id, prompt: '登录这块交给你', askUser: true })
    await settled(boss.id)
    const before = (await get(boss.id)).messages.length
    await assert.rejects(review(boss.id, { base: 'no-such-branch' }), /找不到分支「no-such-branch」/)
    assert.equal((await get(boss.id)).messages.length, before, '分支名写错当场说，不白跑一轮')
    git('branch', 'before-login', 'HEAD~1')
    await review(boss.id, { base: 'before-login' })
    const asked = await waitFor(
      async () => {
        const t = await get(boss.id)
        return t.requests.length ? t : null
      },
      { label: '评审回来、逐条问用户', timeout: 60000 },
    )
    const sent = asked.messages.slice(before).filter((m) => m.role === 'user')
    assert.equal(sent[0].text, '审查相对 before-login 的改动', '对话里只显示一句短的')
    const [judged] = reviews(asked)
    assert.deepEqual(
      [judged.submitted.verdict, judged.submitted.blockers.map((b) => b.id)],
      ['fail', ['R1', 'R2']],
      '结论走 submit_verdict，每条有编号',
    )
    const letter = readLog(log)
      .filter((c) => (c.input ?? '').includes('相对「before-login」的改动'))
      .at(-1)
    assert.match(letter?.input ?? '', /logic\.ts/, '评审收到相对那个分支的差异，不用派它的人自己去取')
    assert.deepEqual(
      asked.requests[0].questions.map((q) => [q.header, q.options.map((o) => o.label ?? o)]),
      [
        ['R1', ['采纳', '驳回', '先记下，这次不改']],
        ['R2', ['采纳', '驳回', '先记下，这次不改']],
      ],
    )
    await call('POST', `/tasks/${boss.id}/requests/${asked.requests[0].id}`, { allow: true, answers: ['采纳', '驳回'] })
    const told = (await settled(boss.id)).messages.find((m) => m.answers?.length)
    assert.deepEqual(
      told.answers.map((x) => x.answer),
      ['采纳', '驳回'],
    )
    step('审查改动：协调器派一次评审，意见带 R 编号，逐条问用户采纳还是驳回；分支名写错当场说')

    // 子对话的提问先到父对话：父对话关着「提问」就由它的 AI 答，用户点的这次评审不能变成 AI 替他定
    const kid = await open({ agentId: coder.id, parentTaskId: top.id, prompt: 'ONLY_TALK 看一眼登录页', askUser: true })
    await settled(kid.id)
    assert.equal((await get(top.id)).askUser, false)
    writeFileSync(path.join(project.path, 'left.ts'), 'export const c = 3\n')
    await review(kid.id)
    const kidAsk = await waitFor(
      () => readLog(log).find((c) => (c.input ?? '').includes('## 用户要审查改动') && c.input.includes('不要提问')),
      { label: '子对话收到要求', timeout: 20000 },
    )
    assert.match(kidAsk.input, /这次评审收尾时一样算数/)
    await settled(kid.id)
    step('子对话里点审查改动：父对话关着提问时列给用户自己回，不交给父对话的 AI 定')

    // 要求还没交到 CLI 就出错（连不上模型）：对话里只有那句短的，点「重试」要把完整的要求再交一遍，不能只说「接着做」
    const down = await agent({ name: '连不上', cli: 'commandcode', instructions: '改代码。', canDelegate: true })
    const lost = await open({ agentId: down.id, prompt: 'ONLY_TALK 先聊两句' })
    await settled(lost.id)
    await review(lost.id, { base: 'NETDOWN 只看登录页' })
    assert.equal((await settled(lost.id)).status, 'failed')
    const full = () => readLog(log).filter((c) => /## 用户要审查改动[^]*NETDOWN/.test(c.input ?? '')).length
    const sentBefore = full()
    assert.ok(sentBefore > 0)
    await call('POST', `/tasks/${lost.id}/resume`, {})
    await waitFor(() => full() > sentBefore, { label: '重试带上完整的审查要求', timeout: 20000 })
    const said = (await settled(lost.id)).messages.filter((m) => m.role === 'user').map((m) => m.text)
    assert.deepEqual(said, ['ONLY_TALK 先聊两句', '/review NETDOWN 只看登录页'], '对话里还是那句短的，不多一条')
    step('审查改动没交到 CLI 就出错：点重试重新交完整的要求')
    await call('DELETE', `/tasks/${boss.id}`)
    await call('DELETE', `/tasks/${top.id}`)
    // 计划没做完时面板隔 2 秒推它一次，而假 CLI 每轮都写文件、不算空转，会一直推下去，用例发的消息就撞进那些轮次里。
    // 这一片只看评审门禁，不测推计划（在 09 分片）
  },
  { env: { AGENT_PANEL_PLAN_NUDGE_MS: '600000' } },
)
