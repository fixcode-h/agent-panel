/**
 * 界面检查分片：工作流停下以后再回答节点留下的「待你决定」。真服务端 + 假 CLI（ASK_FILE，提问关着时记成卡片）。
 * - 对话里起的（Claude Code）：选到一半运行结束，面板和已经选的都还在，说明和按钮换成「再做一次」；交给发起它的对话，再起一次；
 * - 直接运行的（Codex）：收起的节点卡片上看得到卡片，流程图的节点上有「待你决定」；退回到提问的节点带着选择重跑，答过的不再显示成待回答；
 * - 再做一次没交出去：原因弹出来，选好的还在；发起它的对话删了：照实写原因和怎么办，选择能复制走。
 */
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { runRealShard } from './harness.mjs'

await runRealShard(import.meta.filename, async (api) => {
  const { base, check, errors } = api
  const real = api.api
  const { project, A, B, agent } = await real.setupBase()
  const boss = await agent({
    name: '统筹',
    cli: 'claude',
    instructions: '你是统筹。',
    canDelegate: true,
    canPlan: true,
  })
  const p = await api.page({ width: 1280, height: 860 })
  const get = (id) => real.call('GET', `/tasks/${id}`)
  const open = (t) => p.goto(`${base}#/projects/${encodeURIComponent(t.projectId)}/${encodeURIComponent(t.id)}`)
  const want = (loc, why) =>
    loc
      .first()
      .waitFor({ timeout: 15000 })
      .catch(() => errors.push(`待你决定：${why}`))
  const until = (id, ok, label) =>
    real.waitFor(async () => ((t) => (ok(t) ? t : undefined))(await get(id)), { label, timeout: 60000 })
  const phase = (id, ph) => until(id, (t) => t.flowRun.phase === ph && t.status !== 'running', `运行到 ${ph}`)
  const askOf = async (id) => (await get(id)).messages.find((m) => m.flowAsk).flowAsk

  const qfile = path.join(real.tmp, 'questions.json')
  const opt = (label, description = '') => ({ label, description })
  writeFileSync(
    qfile,
    JSON.stringify([
      { header: '登录', question: '登录方式用哪一种？', options: [opt('短信验证码', '要接短信服务'), opt('账号密码')] },
      { header: '记住我', question: '要不要「记住我」？', options: [opt('要'), opt('不要')] },
    ]),
  )
  // 「方案」提问，「调研」跑得慢：卡片出来时运行还没结束，来得及选到一半
  const node = (id, title, instructions, x, y) => ({ id, title, agentId: '', instructions, x, y })
  const flow = (name, mainAgentId, slow) =>
    real.call('POST', '/workflows', {
      name,
      description: '',
      mainAgentId,
      members: [],
      kind: 'readonly',
      flows: [
        {
          id: 'main',
          name: '主流程',
          nodes: [
            node('plan', '方案', `写方案。ASK_FILE(${qfile})`, 0, 0),
            node('side', '调研', slow ? 'SLOW 查一下现状。' : '查一下现状。', 0, 200),
            node('sum', '汇总', '汇总。', 300, 0),
          ],
          edges: ['start>plan', 'start>side', 'plan>sum', 'side>sum', 'sum>end'].map((e, i) => {
            const [from, to] = e.split('>')
            return { id: `e${i}`, from, to }
          }),
        },
      ],
      entryFlowId: 'main',
      document: '',
    })
  const own = await flow('登录流程', A.id, true)
  const direct = await flow('直接流程', B.id, false)
  await real.call('PUT', `/projects/${project.id}`, { ...project, workflowIds: [own.id, direct.id] })
  /** 从对话里起一次运行（用户点名原来的工作流，不弹授权卡） */
  const started = async () => {
    const script = path.join(real.tmp, 'start.json')
    const args = { workflow: own.name, input: '做一个登录页', title: '登录页' }
    writeFileSync(script, JSON.stringify([{ tool: 'start_workflow', args }]))
    const parent = await real.call('POST', '/tasks', {
      projectId: project.id,
      mode: 'agent',
      agentId: boss.id,
      prompt: `用工作流「${own.name}」做 PANEL_SCRIPT(${script})`,
    })
    const run = await real.waitFor(
      async () => {
        const ask = (await get(parent.id)).requests.find((r) => r.rule === 'workflow:start')
        if (ask) await real.call('POST', `/tasks/${parent.id}/requests/${ask.id}`, { allow: true })
        return (await real.call('GET', `/tasks?owner=${parent.id}`))[0]
      },
      { label: '对话里起的运行', timeout: 60000 },
    )
    return { parent, run }
  }
  const card = p.locator('[data-flow-ask]')
  const panel = p.getByRole('dialog', { name: 'AI 的问题' })
  const again = p.getByRole('button', { name: '再做一次', exact: true })
  const submit = panel.getByRole('button', { name: '按这个选择再做一次' })
  const ENDED = '这次运行已经结束，回答不会再改它的结果'

  // 对话里起的：没结束时照旧能回答；选到一半运行结束，选择还在，说明和按钮换掉
  const { parent, run } = await started()
  await until(run.id, (t) => t.messages.some((m) => m.flowAsk), '记成待你决定')
  await open(run)
  await p.getByRole('button', { name: '回答', exact: true }).first().click()
  await panel.getByText('账号密码').click()
  await phase(run.id, 'done')
  await want(panel.getByText(ENDED), '选到一半运行结束，面板没有说回答不会再改它的结果')
  await panel.getByText('不要', { exact: true }).click()
  await check(p, '待你决定-选到一半运行结束', [ENDED, '发给发起它的对话', '按这个选择再做一次'])
  await submit.click()
  await want(p.getByText('已发给发起它的对话', { exact: false }), '交给发起它的对话以后没有回执')
  const letter = (await get(parent.id)).messages.filter((m) => m.role === 'user').at(-1).text
  if (!letter.startsWith(`用工作流「${own.name}」`) || !letter.includes('→ 账号密码') || !letter.includes('→ 不要'))
    errors.push(`待你决定：发给发起它的对话的话里少了工作流或选择：${letter.slice(0, 200)}`)
  if ((await askOf(run.id)).redo !== 'owner') errors.push('待你决定：交给发起它的对话以后没有标成已回答')

  // 直接运行的：收起的节点上看得到卡片，流程图上有标记；退回到提问的节点重跑
  await real.call('PUT', '/settings', { defaultCli: 'codex' })
  const d = await real.call('POST', '/tasks', {
    projectId: project.id,
    mode: 'workflow',
    workflowId: direct.id,
    prompt: '做一个登录页',
  })
  await phase(d.id, 'done')
  await open(d)
  await want(card.filter({ hasText: ENDED }), '节点收起时看不到里面的「待你决定」')
  await check(p, '待你决定-收起的节点', ['待你决定', '退回到「方案」重跑'])
  await again.first().click()
  await panel.getByText('短信验证码').click()
  await panel.getByText('要', { exact: true }).click()
  // 切到流程图再回来：没提交的选择不丢，节点上看得出里面有待你决定
  const view = (name) => p.getByRole('tab', { name, exact: true }).click()
  await view('流程图')
  await want(
    p.locator('.react-flow__node').filter({ hasText: '方案' }).getByText('待你决定'),
    '流程图的节点上没有「待你决定」',
  )
  await check(p, '待你决定-流程图标记', ['待你决定'])
  await view('对话')
  if (!(await panel.count())) await again.first().click()
  await submit.click()
  await want(p.getByText('已退回到「方案」', { exact: false }), '退回重跑以后没有回执')
  const redone = await phase(d.id, 'done')
  if (!redone.flowRun.decisions.some((x) => x.kind === 'back' && x.text.includes('→ 短信验证码')))
    errors.push('待你决定：退回重跑的节点没有带上选择')
  await card
    .filter({ hasText: ENDED })
    .waitFor({ state: 'detached', timeout: 15000 })
    .catch(() => errors.push('待你决定：重跑完了，答过的卡片还显示成待回答'))

  // 没交出去、发起它的对话删了：写清原因和怎么办，选择能复制走
  await real.call('PUT', '/settings', { defaultCli: 'claude' })
  const lost = await started()
  await phase(lost.run.id, 'done')
  await open(lost.run)
  await again.first().click()
  await panel.getByText('账号密码').click()
  await panel.getByText('要', { exact: true }).click()
  // 没交出去（服务端回 409，原因各种各样）：说明那一句不变，原因不弹出来就像点了没反应
  const why = '没能发给发起它的对话「统筹」：项目目录读不出来'
  await p.route('**/again', (r) => r.fulfill({ status: 409, json: { error: why } }))
  await submit.click()
  await want(p.getByText(why), '再做一次没交出去时看不到原因')
  // 提示先出来、按钮随后才从「交出中」恢复：等它能点，不在看到提示的那一刻就下结论
  await submit
    .click({ trial: true, timeout: 5000 })
    .catch(() => errors.push('待你决定：没交出去以后选好的没留着，不能再点一次'))
  await p.unroute('**/again')
  const expected = errors.findIndex((e) => /控制台错误.*409.*\/again/.test(e))
  if (expected >= 0) errors.splice(expected, 1)
  await panel.getByRole('button', { name: '先不回答' }).click()
  await real.call('DELETE', `/tasks/${lost.parent.id}`)
  await open(lost.run)
  await want(card.filter({ hasText: '发起它的对话已经删除' }), '发起它的对话删了，卡片没有写原因')
  await p.getByRole('button', { name: '选好后复制' }).click()
  await panel.getByText('账号密码').click()
  await panel.getByText('要', { exact: true }).click()
  await p.setViewportSize({ width: 390, height: 844 })
  await check(p, '待你决定-发起它的对话删了', ['从回收站恢复它再来选', '复制问题和选择'])
  // 手机宽度：正在答的那题的标签整个看得见，节点名不挤成竖排
  const fit = await panel.evaluate((el) => {
    const [tab, list] = ['[role=tab][aria-selected=true]', '[role=tablist]'].map((s) =>
      el.querySelector(s).getBoundingClientRect(),
    )
    const name = [...el.querySelectorAll('span')].find((x) => x.textContent === '方案' && !x.children.length)
    return {
      tab: tab.right <= list.right + 1 && tab.left >= list.left - 1,
      name: name.getClientRects().length === 1 && name.offsetHeight < 24,
    }
  })
  if (!fit.tab || !fit.name) errors.push(`待你决定：手机宽度下标题行放不下（${JSON.stringify(fit)}）`)
  await panel.getByRole('button', { name: '复制问题和选择' }).click()
  await want(p.getByText('问题和你的选择已复制'), '复制以后没有回执')
})
