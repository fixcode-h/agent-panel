/**
 * 端到端测试分片：对话任务、自定义 CLI / Pi、空回合、命令与导入、停止、插话、额度、压缩、审查、执行中发消息
 *
 * 和其他分片并行跑：每个分片自己有临时数据目录、假 CLI 日志、端口和服务（见 harness.mjs），
 * 互不影响。总入口 scripts/e2e.mjs 并行跑全部分片并汇总。
 */
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'

import path from 'node:path'
import { startFakeApi } from './fake-api.mjs'
import { runShard } from './harness.mjs'

await runShard('对话与续接', async (api) => {
  const {
    baseUrl: base,
    root,
    fake,
    dataDir,
    log,
    call,
    sleep,
    waitFor,
    waitDone,
    calls,
    readLog,
    step,
    cli,
    git,
    setupBase,
  } = api
  const { project, B, C, settings } = await setupBase()
  // 自定义 CLI：数据目录 config/clis/ 下放一份配置（scripts/e2e/fixtures/custom-cli.json），
  // 覆盖「配置文件写的 stdin CLI」这条执行路径：按配置拼参数、解析 stream-json
  const customSpec = JSON.parse(readFileSync(path.join(root, 'scripts/e2e/fixtures/custom-cli.json'), 'utf8'))
  const cliDir = path.join(dataDir, 'config/clis')
  mkdirSync(cliDir, { recursive: true })
  writeFileSync(path.join(cliDir, 'custom.json'), JSON.stringify({ ...customSpec, command: fake }))
  await call('POST', '/clis/specs/reload', {})
  // ---- 对话任务 ----
  let chat = await call('POST', '/tasks', {
    projectId: project.id,
    mode: 'chat',
    agentId: C.id,
    prompt: '解释一下项目结构',
  })
  chat = await waitDone(chat.id)
  assert.equal(chat.status, 'done')
  // 对话提示由「用户这次的消息」和授权、工作流、执行方式等几段拼成，任务描述在最前面
  assert.match(calls().at(-1).input, /^## 用户这次的消息\n解释一下项目结构\n\n/, '任务描述在对话提示的开头')
  await call('POST', `/tasks/${chat.id}/messages`, { text: '继续' })
  chat = await waitDone(chat.id)
  let c = calls().at(-1)
  assert.ok(c.args.includes('--resume') && c.args.includes(chat.sessions[C.id]))
  step('对话任务：直接发给选中的 Agent，继续对话会续接会话')

  // 对话选了一家供应商：这一轮由能跑它的 CLI 跑，标题直接问那家的接口（没填密钥、用账号的走 CLI，见 02-workflow）
  {
    const fakeApi = await startFakeApi()
    api.onExit(fakeApi.stop)
    await call('PUT', '/settings', { apis: [fakeApi.provider] })
    const x = await call('POST', '/tasks', {
      projectId: project.id,
      mode: 'chat',
      agentId: '',
      model: `${fakeApi.provider.id}::fake-big`,
      prompt: '修一下登录页',
    })
    const done = await waitDone(x.id)
    assert.equal(done.status, 'done', done.messages.at(-1)?.text)
    await waitFor(async () => (await call('GET', `/tasks/${x.id}`)).title === '修一下登录页·接口', {
      label: '标题由接口起好',
    })
    assert.deepEqual(
      fakeApi.hits.map((h) => [h.url, h.body.model]),
      [['/v1/messages', 'fake-big']],
    )
    await call('PUT', '/settings', settings)
  }
  step('对话走供应商：标题直接问接口，不另起 CLI')

  // ---- 不用角色：直接用默认 CLI（以前的「默认 Agent」去掉了） ----
  const allAgents = await call('GET', '/agents')
  assert.ok(!allAgents.some((x) => x.id === 'default-agent'), '不再有自带的默认 Agent')
  const def = { id: '' }
  let dc = await call('POST', '/tasks', { projectId: project.id, mode: 'chat', agentId: def.id, prompt: '默认' })
  dc = await waitDone(dc.id)
  c = calls().at(-1)
  assert.equal(c.kind, 'claude')
  assert.equal(c.args[c.args.indexOf('--model') + 1], 'sonnet', '用默认 CLI 的默认模型')
  assert.ok(dc.runMs > 0 && !dc.runStartedAt, '记下执行时间')
  dc = await call('POST', '/tasks', {
    projectId: project.id,
    mode: 'chat',
    agentId: def.id,
    model: 'claude-opus-5-5',
    effort: 'high',
    prompt: '换模型',
  })
  dc = await waitDone(dc.id)
  c = calls().at(-1)
  assert.equal(c.args[c.args.indexOf('--model') + 1], 'claude-opus-5-5', '对话时临时换的模型')
  assert.equal(c.args[c.args.indexOf('--effort') + 1], 'high')
  await call('POST', `/tasks/${dc.id}/messages`, { text: '继续' })
  await waitDone(dc.id)
  c = calls().at(-1)
  assert.equal(c.args[c.args.indexOf('--model') + 1], 'claude-opus-5-5', '继续对话也用临时换的模型')
  // 对话时选别的 CLI：默认 Agent 换成那个 CLI 执行，继续对话也用它
  dc = await call('POST', '/tasks', {
    projectId: project.id,
    mode: 'chat',
    agentId: def.id,
    cli: 'codex',
    prompt: '换 CLI',
  })
  assert.equal(dc.cli, 'codex')
  dc = await waitDone(dc.id)
  assert.equal(dc.status, 'done', dc.messages.at(-1)?.text)
  assert.equal(calls().at(-1).kind, 'codex', '对话时选的 CLI')
  await call('POST', `/tasks/${dc.id}/messages`, { text: '继续' })
  await waitDone(dc.id)
  assert.equal(calls().at(-1).kind, 'codex', '继续对话也用选的 CLI')
  // 自定义 CLI：按配置文件（scripts/e2e/fixtures/custom-cli.json）拼参数、解析 stream-json
  let gm = await call('POST', '/tasks', {
    projectId: project.id,
    mode: 'chat',
    agentId: def.id,
    cli: 'custom',
    prompt: '用自定义 CLI',
  })
  gm = await waitDone(gm.id)
  assert.equal(gm.status, 'done', gm.messages.at(-1)?.text)
  c = calls().at(-1)
  assert.equal(c.kind, 'custom')
  assert.ok(c.args.includes('--approval-mode') && c.args.includes('auto_edit'), c.args.join(' '))
  assert.match(c.input, /^## 用户这次的消息\n用自定义 CLI\n\n/, '任务描述从 stdin 传入')
  const gReply = gm.messages.filter((m) => m.role === 'agent').at(-1)
  assert.match(gReply.text, /这是 custom 的回复/)
  assert.deepEqual(
    gReply.tools.map((x) => x.kind),
    ['read', 'edit'],
    '工具调用按名字认出读文件、改文件',
  )
  assert.equal(gm.usage.inputTokens, 5000, JSON.stringify(gm.usage))
  await call('POST', `/tasks/${gm.id}/messages`, { text: '继续' })
  await waitDone(gm.id)
  c = calls().at(-1)
  assert.equal(c.args[c.args.indexOf('--resume') + 1], gm.sessions[gm.agentId], '继续时续接会话')
  // 自定义 CLI 没有系统提示词参数，角色只在会话第一轮带：续接时角色没变不重发，变了（内置角色随版本更新、用户改了）补发新版
  const gRole = await call('POST', '/agents', {
    name: '戊',
    cli: 'custom',
    description: '',
    model: '',
    icon: 'bot',
    categoryId: '',
    extraArgs: [],
    enabled: true,
    instructions: '你是戊，旧版设定。',
  })
  let gr = await call('POST', '/tasks', { projectId: project.id, mode: 'chat', agentId: gRole.id, prompt: '第一轮' })
  gr = await waitDone(gr.id)
  assert.match(calls().at(-1).input, /## 你的角色\n你是戊，旧版设定。/, '第一轮带角色设定')
  await call('POST', `/tasks/${gr.id}/messages`, { text: '第二轮' })
  await waitDone(gr.id)
  assert.ok(!calls().at(-1).input.includes('你的角色'), '角色没变时续接不重发')
  await call('PUT', `/agents/${gRole.id}`, { ...gRole, instructions: '你是戊，新版设定。' })
  await call('POST', `/tasks/${gr.id}/messages`, { text: '第三轮' })
  await waitDone(gr.id)
  c = calls().at(-1)
  assert.ok(c.args.includes('--resume'), '仍然续接原会话')
  assert.match(c.input, /## 你的角色（已更新[^\n]*\n你是戊，新版设定。/, '角色变了：续接时补发新版')
  await call('DELETE', `/tasks/${gr.id}`)
  // 只回一句「我先…」就收尾（零工具、零改动）：不挂空回合提示，面板补一次很短的收尾自检（ADR 0041，用户 2026-11-02 定），
  // 自检那一轮没动手就算确认完成，不再推。判定只看动没动手，不按回复文字猜
  step('只回一句就收尾：补一次收尾自检，确认完成后不再推')
  let emp = await call('POST', '/tasks', {
    projectId: project.id,
    mode: 'chat',
    agentId: def.id,
    cli: 'claude',
    prompt: 'FAKE_EMPTY 看一下这个项目',
  })
  emp = await waitFor(
    async () => {
      const x = await call('GET', `/tasks/${emp.id}`)
      return x.messages.some((m) => m.role === 'agent' && /SELF_CHECK_GOT/.test(m.text)) && !x.working ? x : null
    },
    { timeout: 20000, label: '收尾自检那一轮做完' },
  )
  await sleep(3000)
  emp = await call('GET', `/tasks/${emp.id}`)
  assert.ok(
    !emp.messages.some((m) => m.alert?.kind === 'empty_turn'),
    `不能再挂空回合提示；现有消息：${JSON.stringify(emp.messages.map((x) => [x.role, x.error ?? false, x.text.slice(0, 30)]))}`,
  )
  const empChecks = emp.messages.filter((m) => m.panel === 'nudge')
  assert.equal(empChecks.length, 1, '只自检一次')
  assert.match(empChecks[0].text, /收尾自检[\s\S]*end_turn/)
  const empAgent = emp.messages.filter((m) => m.role === 'agent')
  assert.equal(empAgent.length, 2, '模型那一轮加自检那一轮')
  assert.match(empAgent[0].text, /我先把工作区更新到最新/)

  // 动了手（跑了几条命令）却没列计划就收尾：不硬要求列计划，补一次收尾自检；自检那一轮没动手就算完成，不来回推
  // （用户 2026-11-02 报：删完本地分支说「现在删除远端」就停了；同日定：不需要计划的事处理完就算完成）
  step('动了手却没列计划就收尾：收尾自检一次，不逼它列计划、不来回推')
  const np = await call('POST', '/tasks', {
    projectId: project.id,
    mode: 'chat',
    agentId: def.id,
    cli: 'claude',
    prompt: 'NOPLAN_ACTS 清理已合并的分支',
  })
  const npDone = await waitFor(
    async () => {
      const x = await call('GET', `/tasks/${np.id}`)
      return !x.working && x.messages.some((m) => m.role === 'agent' && /SELF_CHECK_GOT/.test(m.text)) ? x : null
    },
    { timeout: 20000, label: '收尾自检那一轮做完' },
  )
  await sleep(3000)
  const npNow = await call('GET', `/tasks/${np.id}`)
  assert.equal(npNow.messages.filter((m) => m.panel === 'nudge').length, 1, '只自检了一次')
  assert.match(npNow.messages.find((m) => m.panel === 'nudge').text, /收尾自检/)
  assert.doesNotMatch(npNow.messages.find((m) => m.panel === 'nudge').text, /set_plan/, '不逼它列计划')
  assert.ok(!npDone.working)
  await call('DELETE', `/tasks/${np.id}`)

  // 结束前钩子（ADR 0049）：假 CLI 照真的 Claude Code 跑 --settings 里的 Stop 钩子（输入带 HOOK_MODE 时）。
  // 面板在同一轮里拦住、让它接着做：对话里只多一行「面板让它接着做」，不再另起一轮【面板】提醒
  const hookLog = () =>
    existsSync(`${log}.hook`)
      ? readFileSync(`${log}.hook`, 'utf8')
          .trim()
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l))
      : []
  step('结束前钩子：只说一句就要结束，同一轮里拦住自检一次，不另发提醒')
  rmSync(`${log}.hook`, { force: true })
  const hk = await call('POST', '/tasks', {
    projectId: project.id,
    mode: 'chat',
    agentId: def.id,
    cli: 'claude',
    prompt: 'HOOK_MODE FAKE_EMPTY 看一下这个项目',
  })
  await waitDone(hk.id)
  await sleep(3000)
  const hkNow = await call('GET', `/tasks/${hk.id}`)
  const marks = hkNow.messages.filter((m) => m.panel === 'hook')
  assert.equal(
    marks.length,
    1,
    `拦了一次；现有消息：${JSON.stringify(hkNow.messages.map((m) => [m.role, m.panel ?? '', m.text.slice(0, 30)]))}`,
  )
  assert.match(marks[0].text, /收尾自检/)
  assert.equal(hkNow.messages.filter((m) => m.panel === 'nudge').length, 0, '钩子拦过的不再另发提醒')
  const hkAgent = hkNow.messages.filter((m) => m.role === 'agent')
  assert.match(hkAgent.at(-1).text, /SELF_CHECK_GOT/, '同一轮里接着答了自检')
  assert.ok(
    !hkNow.messages.some((m) => m.role === 'user' && /Stop hook feedback/.test(m.text)),
    '钩子的说明不画成用户消息',
  )
  assert.equal(calls().filter((c) => c.input.includes('HOOK_MODE')).length, 1, '只起了一次 CLI：没有另开一轮')
  assert.deepEqual(
    hookLog().map((h) => [h.active, h.block]),
    [
      [false, true],
      [true, false],
    ],
    '先拦一次，接着做完再问就放行',
  )
  await call('DELETE', `/tasks/${hk.id}`)

  // Codex（ADR 0049 第三期）：钩子用 -c 传，面板把自己那几条的信任也用 -c 带过去，信任过的钩子才会跑
  step('Codex 的结束前钩子：信任随参数带过去，同一轮里拦住自检一次，不另发提醒')
  rmSync(`${log}.hook`, { force: true })
  rmSync(`${log}.trust`, { force: true })
  // 钩子按 CLI 定义里的 minVersion 装（Codex 实测过的是 0.166）：假 CLI 默认报 0.0.1，这里报一个够的版本再重新检测
  writeFileSync(`${log}.ver`, '0.166.0')
  await call('GET', '/clis?refresh=1')
  const cx = await call('POST', '/tasks', {
    projectId: project.id,
    mode: 'chat',
    agentId: def.id,
    cli: 'codex',
    prompt: 'HOOK_MODE FAKE_EMPTY 看一下这个项目',
  })
  await waitDone(cx.id)
  await sleep(3000)
  const cxNow = await call('GET', `/tasks/${cx.id}`)
  // 信任随启动参数带过去（ADR 0104）：面板不再往 Codex 的配置里写信任
  assert.ok(!existsSync(`${log}.trust`), '没有用 config/batchWrite 写 Codex 的配置')
  assert.equal(cxNow.messages.filter((m) => m.panel === 'hook').length, 1, '拦了一次')
  assert.equal(cxNow.messages.filter((m) => m.panel === 'nudge').length, 0, '钩子拦过的不再另发提醒')
  assert.match(cxNow.messages.filter((m) => m.role === 'agent').at(-1).text, /SELF_CHECK_GOT/, '同一轮里接着答了自检')
  assert.deepEqual(
    hookLog().map((h) => [h.active, h.block]),
    [
      [false, true],
      [true, false],
    ],
  )
  await call('DELETE', `/tasks/${cx.id}`)
  rmSync(`${log}.ver`, { force: true })
  await call('GET', '/clis?refresh=1')

  step('结束前钩子：动了手没列计划就收尾，同一轮里自检一次；确认完没再动手的不再问')
  rmSync(`${log}.hook`, { force: true })
  const hn = await call('POST', '/tasks', {
    projectId: project.id,
    mode: 'chat',
    agentId: def.id,
    cli: 'claude',
    prompt: 'HOOK_MODE NOPLAN_ACTS 清理已合并的分支',
  })
  await waitDone(hn.id)
  await sleep(3000)
  const hnNow = await call('GET', `/tasks/${hn.id}`)
  assert.equal(hnNow.messages.filter((m) => m.panel === 'hook').length, 1, '自检一次')
  assert.equal(hnNow.messages.filter((m) => m.panel === 'nudge').length, 0, '一轮结束后不再补一遍')
  assert.deepEqual(
    hookLog().map((h) => h.block),
    [true, false],
  )
  await call('DELETE', `/tasks/${hn.id}`)

  // 用户钩子（ADR 0049 第二期）：设置页里建一个「不许跑 npm test」的工具前钩子，对话里真的被拦下，
  // 工具那一行显示成失败、带上原因，「最近触发」里记了一笔
  step('用户钩子：工具前拒绝一条命令，工具行显示失败和原因，最近触发里有记录')
  const made = await call('POST', '/hooks', {
    name: '不许跑 npm test',
    event: 'tool.before',
    match: { tool: 'shell', path: '', command: 'npm test' },
    action: {
      type: 'command',
      script: "process.stdout.write(JSON.stringify({ deny: true, reason: '这个项目不跑 npm test' }))",
    },
    enabled: true,
  })
  assert.equal(made.hook.enabled, true)
  const ut = await call('POST', '/tasks', {
    projectId: project.id,
    mode: 'chat',
    agentId: def.id,
    cli: 'claude',
    prompt: 'HOOK_MODE 跑一下测试',
  })
  const utDone = await waitDone(ut.id)
  const npmTest = utDone.messages
    .flatMap((m) => (m.role === 'agent' ? m.tools : []))
    .find((x) => /npm test/.test(x.label))
  assert.ok(
    npmTest,
    `有 npm test 这一行；现有工具：${JSON.stringify(utDone.messages.flatMap((m) => m.tools ?? []).map((x) => x.label))}`,
  )
  assert.equal(npmTest.failed, true, '被钩子拒绝的调用显示成失败')
  assert.match(npmTest.output ?? '', /这个项目不跑 npm test/)
  const trig = await call('GET', '/hooks/triggers')
  assert.ok(
    trig.some((x) => x.name === '不许跑 npm test' && x.result === 'deny'),
    '最近触发里记了这次拒绝',
  )
  // 保存前校验：语法错误的脚本存不进去
  const bad = await fetch(`${base}/hooks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: '坏的', event: 'tool.after', action: { type: 'command', script: 'let = ;' } }),
  })
  assert.equal(bad.status, 400, '语法错误的脚本存不进去')
  await call('DELETE', `/hooks/${made.hook.id}`)
  await call('DELETE', `/tasks/${ut.id}`)

  // 只通知的面板事件（ADR 0049 第三期）：对话完成一轮时，「对话完成」上的脚本钩子真的跑，输入里有对话和状态
  step('面板事件：对话完成一轮时跑「对话完成」上的钩子')
  const doneFile = `${log}.task-done`
  rmSync(doneFile, { force: true })
  const notifyHook = await call('POST', '/hooks', {
    name: '完成通知',
    event: 'task.done',
    action: {
      type: 'command',
      script: `import { appendFileSync } from 'node:fs'\nlet raw = ''\nprocess.stdin.on('data', (c) => (raw += c)).on('end', () => appendFileSync(${JSON.stringify(doneFile)}, raw + '\\n'))`,
    },
    enabled: true,
  })
  const nt = await call('POST', '/tasks', {
    projectId: project.id,
    mode: 'chat',
    agentId: def.id,
    prompt: '看一下 README',
  })
  await waitDone(nt.id)
  let doneLines = []
  for (let i = 0; i < 20 && !doneLines.length; i++) {
    await sleep(500)
    doneLines = existsSync(doneFile)
      ? readFileSync(doneFile, 'utf8')
          .trim()
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l))
      : []
  }
  assert.ok(
    doneLines.some((x) => x.event === 'task.done' && x.task.id === nt.id),
    `钩子收到了这个对话的完成事件：${JSON.stringify(doneLines)}`,
  )
  await call('DELETE', `/hooks/${notifyHook.hook.id}`)
  await call('DELETE', `/tasks/${nt.id}`)

  // 回放真实 Claude Code 录下的输出（scripts/fake-cli/replay.mjs）：面板按原来的事件顺序解析出正文、工具调用和用量；
  // 录像只有一轮，面板再起一轮时假 CLI 报错，不会悄悄当成成功
  step('回放录下的真实 CLI 输出：正文、工具调用、用量照常解析；录像用完再跑报错')
  writeFileSync(`${log}.replay-src`, path.join(root, 'server/exec/fixtures/claude-stream.jsonl'))
  try {
    let rep = await call('POST', '/tasks', {
      projectId: project.id,
      mode: 'chat',
      agentId: def.id,
      cli: 'claude',
      prompt: '把购物车角标改成订阅数量',
    })
    rep = await waitDone(rep.id)
    const said = rep.messages.filter((m) => m.role === 'agent')
    assert.ok(
      said.some((m) => m.text.includes('改好了：角标现在订阅购物车数量。')),
      `回放的最后一句要显示出来：${JSON.stringify(said.map((m) => m.text))}`,
    )
    const tools = said.flatMap((m) => m.tools.map((t) => t.kind))
    assert.ok(tools.includes('read') && tools.includes('edit'), `回放里的读取和修改要解析成工具调用：${tools}`)
    assert.ok(rep.usage.outputTokens > 0, '回放的用量记进对话')
    await call('POST', `/tasks/${rep.id}/messages`, { text: '再改一处' })
    rep = await waitDone(rep.id)
    assert.ok(
      rep.messages.some(
        (m) => (m.error || m.role === 'system' || m.role === 'agent') && /回放录像只有 1 轮/.test(m.text),
      ),
      `录像用完：报错要显示出来；现有消息：${JSON.stringify(rep.messages.map((m) => [m.role, m.text.slice(0, 40)]))}`,
    )
  } finally {
    rmSync(`${log}.replay-src`, { force: true })
  }

  // 一个字都没回的一轮（CLI 报成功、但没有正文也没有用量）：不能算完成，也不自动重试，直接报错。
  // 真实现场是带图请求被网关吞掉：以前那一轮被标成已完成并保活等下一句，用户之后发来的消息全落进死回合
  step('一个字都没回的一轮：报错显示出来，按失败结束，不自动重试')
  let sil = await call('POST', '/tasks', {
    projectId: project.id,
    mode: 'chat',
    agentId: def.id,
    cli: 'claude',
    prompt: 'FAKE_SILENT 分析一下这个对话',
  })
  sil = await waitDone(sil.id, 20000)
  const silNote = sil.messages.find((m) => m.role === 'system' && m.alert?.kind === 'empty_turn')
  assert.ok(
    silNote?.error,
    `空成功的一轮必须留下红色报错，不能静默收尾；现有消息：${JSON.stringify(
      sil.messages.map((x) => [x.role, x.error ?? false, x.text.slice(0, 40)]),
    )}`,
  )
  assert.match(silNote.text, /没有返回任何内容/)
  assert.equal(sil.status, 'failed', '这条要求没被处理，按失败结束')
  assert.equal(
    sil.messages.filter((m) => m.role === 'agent' && m.text.trim()).length,
    0,
    '没有自动重试，也就没有第二轮的回复',
  )
  assert.ok(!calls().some((x) => x.input.includes('上一次请求没有返回任何内容')), '面板不再自动重发这条要求')

  // 保活时第二句才空：同一个进程里前一轮有正文，判定不能把它算进来，
  // 否则这条消息被标成已完成、进程接着保活，用户的话落进死回合（真实现场：17:54、17:55 两条消息都没回应）
  step('保活中的第二句一个字都没回：同样报错，不保活等下一句')
  {
    let sk = await call('POST', '/tasks', {
      projectId: project.id,
      mode: 'chat',
      agentId: def.id,
      cli: 'commandcode',
      askUser: false,
      prompt: '先看代码',
    })
    await call('POST', `/tasks/${sk.id}/seen`, {})
    await call('POST', `/tasks/${sk.id}/presence`, { viewerId: 'e2e-silent-keep', active: true })
    for (let i = 0; i < 120 && !sk.awaitingUser; i++) {
      await sleep(100)
      sk = await call('GET', `/tasks/${sk.id}`)
    }
    assert.ok(sk.awaitingUser, '第一轮正常回复完停在等下一句上')
    await call('POST', `/tasks/${sk.id}/messages`, { text: 'FAKE_SILENT 第二句' })
    const after = () => sk.messages.slice(sk.messages.findIndex((m) => m.text === 'FAKE_SILENT 第二句') + 1)
    const reported = () => after().some((m) => m.role === 'system' && m.error && m.alert?.kind === 'empty_turn')
    for (let i = 0; i < 200 && !reported(); i++) {
      await sleep(150)
      sk = await call('GET', `/tasks/${sk.id}`)
    }
    assert.ok(
      reported(),
      `第二句空回合要报错；现有消息：${JSON.stringify(sk.messages.map((x) => [x.role, x.error ?? false, x.text.slice(0, 40)]))}`,
    )
    await call('POST', `/tasks/${sk.id}/presence`, { viewerId: 'e2e-silent-keep', active: false })
    sk = await waitDone(sk.id, 20000)
    assert.equal(sk.status, 'failed', '没有被处理的一句不能记成完成')
    assert.ok(!after().some((m) => m.role === 'agent' && m.text.trim()), '没有自动重发这一句')
  }

  // 一轮结束就排经验学习，不等进程退出：页面开着时 CLI 保活停在等下一句，run 一直不返回，
  // 以前排学习的那一步在 run 收尾处，要等闲置回收才学（用户 2026-11-05 报「对话完成了不学」）。
  // 这一轮绕路不多过不了闸门，也会把「学到哪了」记进 experience-state.json，据此确认学习在保活期间跑过了
  step('保活的对话一轮结束就学经验，不等进程退出')
  {
    let kp = await call('POST', '/tasks', {
      projectId: project.id,
      mode: 'chat',
      agentId: def.id,
      cli: 'claude',
      askUser: false,
      prompt: '看看代码结构',
    })
    await call('POST', `/tasks/${kp.id}/seen`, {})
    await call('POST', `/tasks/${kp.id}/presence`, { viewerId: 'e2e-learn-keep', active: true })
    kp = await waitFor(
      async () => {
        const x = await call('GET', `/tasks/${kp.id}`)
        return x.awaitingUser && !x.working ? x : null
      },
      { timeout: 15000, label: '第一轮回复完停在等下一句' },
    )
    const expState = path.join(dataDir, 'experience-state.json')
    const learned = () => existsSync(expState) && !!JSON.parse(readFileSync(expState, 'utf8')).learned?.[kp.id]
    await waitFor(learned, {
      timeout: 15000,
      label: '保活期间跑过经验学习',
      describe: () => (existsSync(expState) ? readFileSync(expState, 'utf8') : '没有 experience-state.json'),
    })
    assert.ok((await call('GET', `/tasks/${kp.id}`)).awaitingUser, '学习跑的时候进程还保活着，不是等它退出才学')
    await call('POST', `/tasks/${kp.id}/presence`, { viewerId: 'e2e-learn-keep', active: false })
    await waitDone(kp.id, 30000)
  }

  // Pi：按配置文件（shared/clis/pi.json）拼参数、走 --mode rpc（get_state / prompt / agent_settled）
  // 并行跑全量时同一时刻可能还有别的 Pi 调用（保活、前面用例的自动续轮）：按这一轮的提示词找，
  // 不能取「最后一通」——那样会拿到别的一通，断言看到的参数跟这一轮无关
  const piCall = (prompt) =>
    waitFor(
      () =>
        calls()
          .filter(
            (x) =>
              x.kind === 'pi' &&
              (x.input ?? '').startsWith(`## 用户这次的消息
${prompt}
`),
          )
          .at(-1),
      { label: `「${prompt}」那一轮 Pi 调用` },
    )
  let pm = await call('POST', '/tasks', {
    projectId: project.id,
    mode: 'chat',
    agentId: def.id,
    cli: 'pi',
    prompt: '用 Pi',
  })
  pm = await waitDone(pm.id)
  assert.equal(pm.status, 'done', pm.messages.at(-1)?.text)
  c = await piCall('用 Pi')
  assert.equal(c.kind, 'pi')
  assert.deepEqual(c.args.slice(0, 2), ['--mode', 'rpc'])
  assert.equal(
    c.args[c.args.indexOf('--tools') + 1],
    '+grep,+find,+ls,+codemode,+tool_search',
    '全部工具：在 Pi 默认工具上补搜索，codemode 默认开着并进同一个 --tools',
  )
  assert.ok(!c.args.includes('--exclude-tools'), '全部工具时不去掉任何工具')
  // 起标题和这一轮同时跑：机器慢时这一轮结束前标题已经换成起好的，启动时交出去的还是原来那个
  assert.ok(['用 Pi', pm.title].includes(c.args[c.args.indexOf('--name') + 1]), '对话标题交给 Pi 当会话名')
  assert.match(c.input, /^## 用户这次的消息\n用 Pi\n\n/, '任务描述走 RPC 的 prompt 命令')
  const pReply = pm.messages.filter((m) => m.role === 'agent').at(-1)
  assert.match(pReply.text, /这是 pi 的回复/)
  assert.deepEqual(
    pReply.tools.map((x) => x.kind),
    ['read', 'edit'],
  )
  assert.equal(pm.usage.inputTokens, 4000, JSON.stringify(pm.usage))
  await call('POST', `/tasks/${pm.id}/messages`, { text: '继续' })
  await waitDone(pm.id)
  c = await piCall('继续')
  assert.equal(c.args[c.args.indexOf('--session') + 1], pm.sessions[pm.agentId], '继续时用 --session 续接会话')
  pm = await call('GET', `/tasks/${pm.id}`)
  assert.equal(pm.usage.agents[pm.agentId].context, 4321, '上下文占用以 get_session_stats 为准')
  // 会话栏的上下文细分：Pi 列面板工具时记下各工具的字数，接口按 Pi 的定义读说明文件
  {
    const parts = pm.usage.agents[pm.agentId].parts
    assert.equal(parts?.cli, 'pi', JSON.stringify(parts))
    assert.ok(
      parts.tools.some((x) => x.name === 'get_status' && x.chars > 0),
      '面板工具按字数记下',
    )
    const info = await call('GET', `/tasks/${pm.id}/session?cli=pi`)
    assert.ok(info.dir && Array.isArray(info.memory) && Array.isArray(info.skills), JSON.stringify(info))
  }
  // 压缩走 Pi 的 compact 命令，原地压缩会话；下一轮仍然续接同一个会话，不用写摘要开新会话
  const piSession = pm.sessions[pm.agentId]
  await call('POST', `/tasks/${pm.id}/compact`)
  pm = await waitDone(pm.id)
  // 压缩按操作类型找，同样不取「最后一通」
  c = await waitFor(
    () =>
      calls()
        .filter((x) => x.op === 'compact')
        .at(-1),
    { label: '那一次 compact 调用' },
  )
  assert.equal(c.op, 'compact', 'Pi 用 RPC 的 compact')
  assert.equal(c.args[c.args.indexOf('--session') + 1], piSession, '压缩的是当前会话')
  const piCompact = pm.messages.flatMap((m) => (m.role === 'agent' ? m.tools : [])).find((x) => x.kind === 'compact')
  assert.ok(piCompact, '压缩显示成回复里的一次工具调用（来自 compaction_end）')
  await call('POST', `/tasks/${pm.id}/messages`, { text: '压缩后继续' })
  pm = await waitDone(pm.id)
  c = await piCall('压缩后继续')
  assert.equal(c.args[c.args.indexOf('--session') + 1], piSession, '压缩后仍然续接原来的会话')
  assert.ok(!c.input.includes('之前对话的摘要'), '不用带摘要')
  // 撤回到某条消息：Pi 用 RPC 的 fork 截到那条消息之前，不用带上之前的对话开新会话
  pm = await call('GET', `/tasks/${pm.id}`)
  const piUsers = pm.messages.filter((m) => m.role === 'user' && !m.step)
  const piCut = piUsers.at(-1)
  assert.ok(piCut.turn?.id, `每一轮记下这一轮用户消息的 entryId：${JSON.stringify(piCut.turn)}`)
  assert.notEqual(piCut.turn.id, piUsers.at(-2).turn?.id, '每一轮的 entryId 不一样')
  await call('POST', `/tasks/${pm.id}/rewind`, { messageId: piCut.id })
  await call('POST', `/tasks/${pm.id}/messages`, { text: '换个做法' })
  pm = await waitDone(pm.id)
  assert.equal(pm.status, 'done', pm.messages.at(-1)?.text)
  c = await piCall('换个做法')
  assert.equal(c.forkAt, piCut.turn.id, '分叉到撤回的那条消息之前')
  assert.equal(c.args[c.args.indexOf('--session') + 1], piSession, '先打开原来的会话再分叉')
  assert.ok(!c.args.includes('--fork'))
  assert.ok(!c.input.includes('之前的对话'), '不用把之前的对话塞进提示词')
  assert.notEqual(pm.sessions[pm.agentId], piSession, '分叉出来的是新会话')
  // Pi 出错时退出码也是 0，按最后的 agent_settled 和 assistant 的 stopReason 判断失败
  let pf = await call('POST', '/tasks', {
    projectId: project.id,
    mode: 'chat',
    agentId: def.id,
    cli: 'pi',
    prompt: 'FAIL',
  })
  pf = await waitDone(pf.id)
  assert.equal(pf.status, 'failed')
  assert.match(JSON.stringify(pf.messages), /模拟的失败/)
  // 用户自己加的 CLI：数据目录 config/clis/ 下放一份配置，重新读取后就能用，不用改代码
  writeFileSync(
    path.join(cliDir, 'my-cli.json'),
    JSON.stringify({ ...customSpec, id: 'my-cli', name: 'My CLI', command: fake, color: '#123456' }),
  )
  writeFileSync(path.join(dataDir, 'config/clis/broken.json'), JSON.stringify({ id: 'broken', name: 'x' }))
  const us = await call('POST', '/clis/specs/reload', {})
  assert.deepEqual(us.specs.map((x) => x.id).sort(), ['custom', 'my-cli'])
  assert.ok(
    us.errors.some((e) => /^broken\.json 已跳过：缺少字段 command/.test(e)),
    '写错的配置报出文件名和缺的字段：' + us.errors.join('\n'),
  )
  assert.ok((await call('GET', '/clis')).some((x) => x.id === 'my-cli' && x.installed))
  let mine = await call('POST', '/tasks', {
    projectId: project.id,
    mode: 'chat',
    agentId: def.id,
    cli: 'my-cli',
    prompt: '自己加的',
  })
  mine = await waitDone(mine.id)
  assert.equal(mine.status, 'done', mine.messages.at(-1)?.text)
  assert.match(calls().at(-1).input, /^## 用户这次的消息\n自己加的\n\n/)
  // 只删掉这两个配置：自定义 CLI 注册表里只剩自己加的 custom（broken 留着每次 reload 都会报错）
  rmSync(path.join(cliDir, 'my-cli.json'), { force: true })
  rmSync(path.join(cliDir, 'broken.json'), { force: true })
  assert.deepEqual(
    (await call('POST', '/clis/specs/reload', {})).specs.map((x) => x.id),
    ['custom'],
  )
  step('自定义 CLI 按配置执行；数据目录里加一份配置就能接入新的 CLI')

  // 「/」命令：列出 CLI 自己的命令和 Skill；Claude Code 原样发，其他 CLI 展开成普通要求
  mkdirSync(path.join(project.path, '.claude/commands'), { recursive: true })
  writeFileSync(
    path.join(project.path, '.claude/commands/hello.md'),
    '---\ndescription: 打个招呼\nargument-hint: <名字>\n---\n跟 $ARGUMENTS 打个招呼',
  )
  mkdirSync(path.join(project.path, '.agents/skills/demo-skill'), { recursive: true })
  writeFileSync(
    path.join(project.path, '.agents/skills/demo-skill/SKILL.md'),
    '---\nname: demo-skill\ndescription: 演示用的 Skill\n---\n按演示的步骤做事',
  )
  const cmds = await call('GET', `/clis/claude/commands?projectId=${project.id}`)
  const hello = cmds.find((x) => x.name === 'hello')
  assert.equal(hello?.kind, 'command')
  assert.equal(hello?.hint, '<名字>')
  assert.equal(hello?.description, '打个招呼')
  assert.ok(
    (await call('GET', `/clis/commandcode/commands?projectId=${project.id}`)).some((x) => x.name === 'demo-skill'),
  )
  let sc = await call('POST', '/tasks', { projectId: project.id, mode: 'chat', agentId: def.id, prompt: '/hello 小明' })
  await waitDone(sc.id)
  assert.match(calls().at(-1).input, /^## 用户这次的消息\n\/hello 小明/, 'Claude Code 自己认得命令，原样发')
  sc = await call('POST', '/tasks', {
    projectId: project.id,
    mode: 'chat',
    agentId: def.id,
    cli: 'commandcode',
    prompt: '/demo-skill 做点事',
  })
  await waitDone(sc.id)
  c = calls().at(-1)
  assert.ok(c.input.includes('Skill「demo-skill」') && c.input.includes('按演示的步骤做事'), 'Skill 展开成要求')
  assert.ok(c.input.includes('做点事'))
  // 引入会话：整理成一份 Markdown 附件
  const ref = await call('POST', `/tasks/${sc.id}/transcript`, {})
  assert.ok(ref.name.endsWith('.md'))
  const refText = readFileSync(ref.path, 'utf8')
  assert.ok(refText.includes('# 参考会话') && refText.includes('/demo-skill 做点事'), refText)
  step('「/」命令和 Skill 按 CLI 列出、展开，会话能整理成附件引入')
  // 导入别人导出的任务：只读，密钥再去一遍，不能继续执行
  const at = new Date().toISOString()
  const bundle = {
    format: 'agent-panel/task',
    version: 1,
    exportedAt: at,
    app: '0.0.0',
    task: {
      title: '别人的任务',
      mode: 'chat',
      agentId: 'their-agent',
      status: 'done',
      messages: [
        { id: 'm1', role: 'user', text: '帮我看看', at },
        { id: 'm2', role: 'agent', agentId: 'their-agent', text: '用 sk-xxxxxxxxxxxxxxxxxxxxxxxx 调接口', at },
      ],
      createdAt: at,
      updatedAt: at,
    },
    agents: [{ id: 'their-agent', name: '他们的 Agent', createdAt: at, updatedAt: at }],
  }
  // 导入返回整棵树（父任务在前）：包里没有子对话时只有一个
  const [imp] = await call('POST', '/tasks/import', { projectId: project.id, bundle })
  assert.equal(imp.projectId, project.id)
  assert.equal(imp.imported.agents[0].name, '他们的 Agent')
  assert.ok(!JSON.stringify(imp).includes('sk-xxxxxxxx'), '导入时去掉密钥')
  await assert.rejects(call('POST', `/tasks/${imp.id}/messages`, { text: '继续' }), /导入的任务/)
  await assert.rejects(call('POST', `/tasks/${imp.id}/fork`, { messageId: 'm1' }), /导入的任务/)
  await assert.rejects(call('PATCH', `/tasks/${imp.id}`, { askUser: true }), /导入的任务/)
  assert.equal((await call('PATCH', `/tasks/${imp.id}`, { title: '改个名' })).title, '改个名', '能改名')
  await assert.rejects(call('POST', '/tasks/import', { bundle: { format: 'x' } }), /不是 Agent 面板导出的任务/)
  // 导出父对话会带上子对话：children 一起导入，父子关系指向本机新分配的父任务
  const tree = await call('POST', '/tasks/import', {
    projectId: project.id,
    bundle: {
      ...bundle,
      children: [{ ...bundle.task, id: 'their-child', title: '他们的子对话', messages: [] }],
    },
  })
  assert.equal(tree.length, 2, '父任务和子对话一起导入')
  assert.equal(tree[1].parentTaskId, tree[0].id, '子对话挂在新分配的父任务下')
  assert.equal(tree[1].rootTaskId, tree[0].id)
  const kids = await call('GET', `/tasks/${tree[0].id}/children`)
  assert.deepEqual(
    kids.map((x) => x.id),
    [tree[1].id],
    '子对话栏能看到导入的子对话',
  )
  // 再导出这个父对话：子对话跟着走，包里还有它的父子关系
  const exported = await call('GET', `/tasks/${tree[0].id}/export`)
  assert.equal(exported.bundle.children.length, 1, '导出父对话会带上它的子对话')
  assert.equal(exported.bundle.children[0].parentTaskId, '', '直接挂在父任务下的子对话写成空')
  assert.ok(exported.bytes > 0, '给出包的体积')
  // 删父对话会连带删掉它的子对话（见 DELETE /tasks/:id）
  for (const tk of [tree[0], imp]) await call('DELETE', `/tasks/${tk.id}`)
  step('导入别人导出的任务：连同子对话建成只读的整棵树，去掉密钥，不能继续执行')
  const other = await call('POST', '/tasks', {
    projectId: project.id,
    mode: 'chat',
    agentId: C.id,
    model: 'x',
    prompt: '别的',
  })
  assert.equal(other.model, 'x', '用角色的对话也记下手选的模型（空 = 跟随角色，用户 2026-12-11）')
  await waitDone(other.id)
  // Chat 的「关于我」和记忆（设计报告 Chat P1-4）：Chat 页的对话带上，项目里的对话不带
  await call('PUT', '/chat-memory/about', { about: '叫我小王，回复先给结论' })
  await call('POST', '/chat-memory/items', { text: '用户的电脑是 Windows' })
  assert.ok(!calls().at(-1)?.input.includes('## 关于用户'), '项目里的对话不带「关于我」')
  // Chat 模式：不属于项目的聊天，在数据目录里单独的工作目录执行
  // 旧客户端还会传以前默认 Agent 的 id：按不用角色处理
  let free = await call('POST', '/tasks', { mode: 'chat', agentId: 'default-agent', prompt: '随便聊聊' })
  assert.equal(free.projectId, '')
  assert.equal(free.agentId, '', '旧的默认 Agent id 当成不用角色')
  free = await waitDone(free.id)
  assert.equal(free.status, 'done')
  c = calls().at(-1)
  assert.equal(c.cwd, path.join(dataDir, 'chats', free.id), '聊天不在任何项目目录里执行')
  assert.ok(c.input.includes('## 关于用户') && c.input.includes('叫我小王，回复先给结论'), 'Chat 的对话带上「关于我」')
  assert.ok(c.input.includes('- 用户的电脑是 Windows'), 'Chat 的对话带上记忆')
  await call('POST', `/tasks/${free.id}/messages`, { text: '再说说' })
  free = await waitDone(free.id)
  assert.ok(calls().at(-1).args.includes('--resume'), '聊天继续时续接会话')
  assert.equal(
    (
      await fetch(`${base}/tasks`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode: 'workflow', prompt: 'x' }),
      })
    ).status,
    400,
    '工作流必须选项目',
  )
  // 删除先进回收站：聊天的工作目录留着（7 天内还能恢复）；永久删除时才一起删掉
  const freeDir = path.join(dataDir, 'chats', free.id)
  await fetch(`${base}/tasks/${free.id}`, { method: 'DELETE', headers: { 'content-type': 'application/json' } })
  assert.ok(existsSync(freeDir), '进回收站时聊天工作目录还留着')
  await fetch(`${base}/tasks/${free.id}/permanent`, {
    method: 'DELETE',
    headers: { 'content-type': 'application/json' },
  })
  assert.ok(!existsSync(freeDir), '永久删除时聊天工作目录一起删掉')
  step(
    '不用角色：直接用默认 CLI，对话时可以临时换模型和思考强度，旧的默认 Agent id 当成不用角色；任务记录执行时间；Chat 模式的聊天不属于项目',
  )

  // ---- 停止 ----
  let slow = await call('POST', '/tasks', { projectId: project.id, mode: 'chat', agentId: B.id, prompt: 'SLOW 慢慢来' })
  // 等 CLI 真的起来再停：慢回合会持续一段时间，条件一到就继续，不用固定等满
  await waitFor(() => calls().some((c) => c.input.includes('SLOW 慢慢来')), { label: '任务开始执行' })
  const t0 = Date.now()
  await call('POST', `/tasks/${slow.id}/stop`)
  slow = await waitDone(slow.id, 8000)
  assert.equal(slow.status, 'stopped')
  assert.ok(Date.now() - t0 < 5000, '停止应该很快生效')
  step('停止：进程被结束，任务标记为已停止')

  // ---- 强制停止：任务停下，CLI 进程一起结束（不留给下一句、后台命令也不留在后面）----
  const forcedTask = await call('POST', '/tasks', {
    projectId: project.id,
    mode: 'chat',
    agentId: B.id,
    prompt: 'SLOW 强制停止',
  })
  await waitFor(() => calls().some((c) => c.input.includes('SLOW 强制停止')), { label: '任务开始执行' })
  const forcedPid = calls().at(-1)?.pid
  await call('POST', `/tasks/${forcedTask.id}/stop?force=1`)
  const forcedDone = await waitDone(forcedTask.id, 8000)
  assert.equal(forcedDone.status, 'stopped')
  let forcedEnd = null
  for (let i = 0; i < 40 && !forcedEnd; i++) {
    forcedEnd = calls().find((c) => c.pid === forcedPid)?.end
    if (!forcedEnd) await sleep(150)
  }
  assert.ok(forcedPid && forcedEnd, '强制停止后 CLI 进程结束了')
  step('强制停止：任务停下，CLI 进程一起结束')

  // ---- 插话：Codex 用 turn/steer、Claude Code 写进 stdin、Command Code 用常驻 RPC 的 turn/steer，交给正在跑的这一轮 ----
  {
    const steerLog = () => readLog(`${log}.steer`)
    const chatWith = (extra, prompt) =>
      call('POST', '/tasks', { projectId: project.id, mode: 'chat', agentId: '', prompt, ...extra })
    let a = await chatWith({ cli: 'codex' }, 'SLOW 插话 codex')
    let b = await chatWith({ cli: 'claude' }, 'SLOW 插话 claude')
    let q = await chatWith({ cli: 'commandcode' }, 'SLOW 插话 cmd')
    // 三个都开始跑之后再插话：插话是交给正在跑的这一轮，不用固定等满
    await waitFor(
      () =>
        ['SLOW 插话 codex', 'SLOW 插话 claude', 'SLOW 插话 cmd'].every((t) => calls().some((c) => c.input.includes(t))),
      { label: '三个 CLI 都开始执行' },
    )
    a = await call('POST', `/tasks/${a.id}/messages`, { text: '顺便看看测试' })
    b = await call('POST', `/tasks/${b.id}/messages`, { text: '也看看文档' })
    q = await call('POST', `/tasks/${q.id}/messages`, { text: '插话给命令行' })
    assert.ok(
      a.messages.some((m) => m.role === 'user' && m.text === '顺便看看测试'),
      '插话的内容马上出现在对话里',
    )
    assert.ok(
      q.messages.some((m) => m.role === 'user' && m.text === '插话给命令行'),
      'Command Code 的插话也立刻进对话',
    )
    a = await waitDone(a.id)
    b = await waitDone(b.id)
    q = await waitDone(q.id)
    assert.equal(a.status, 'done')
    assert.equal(b.status, 'done')
    const sl = steerLog()
    assert.ok(
      sl.some((x) => x.kind === 'codex' && x.steered.some((s) => s.includes('顺便看看测试'))),
      'Codex 收到了插话',
    )
    assert.ok(
      sl.some((x) => x.kind === 'claude' && x.steered.some((s) => s.includes('也看看文档'))),
      'Claude Code 收到了插话',
    )
    assert.ok(
      sl.some((x) => x.kind === 'commandcode' && x.steered.some((s) => s.includes('插话给命令行'))),
      'Command Code 收到了插话',
    )
    const at = a.messages.findIndex((m) => m.text === '顺便看看测试')
    assert.ok(
      a.messages.slice(at + 1).some((m) => m.role === 'agent' && m.text.includes('codex 的回复')),
      '插话之后的输出排在插话后面',
    )
    // 命令的输出边跑边显示，完成后不再是执行中
    const run = a.messages.flatMap((m) => m.tools).find((x) => x.kind === 'run')
    assert.equal(run.output, 'total 8\nREADME.md\n')
    assert.ok(!run.running)
    assert.equal(typeof run.ms, 'number', '跑完的命令记下了耗时')
    step('插话：Codex、Claude Code、Command Code 都交给正在跑的这一轮；命令输出边跑边显示')

    // Pi 的插话要等这一批工具跑完才取：模型在前台 sleep 等 CI 时，面板停下命令，把插话作为新的一句交给它
    let pz = await chatWith({ cli: 'pi' }, 'FAKE_PI_SLEEP 等 CI')
    for (let i = 0; i < 40; i++) {
      pz = await call('GET', `/tasks/${pz.id}`)
      if (pz.messages.some((m) => m.tools.some((x) => x.kind === 'run'))) break
      await sleep(150)
    }
    await call('POST', `/tasks/${pz.id}/messages`, { text: '推送远端' })
    pz = await waitDone(pz.id)
    assert.equal(pz.status, 'done', '停下命令不算这一轮失败')
    const redirected = readLog(`${log}.redirect`)
    assert.ok(
      redirected.some((x) => x.text.includes('推送远端') && x.text.includes('面板说明')),
      'Pi 收到的新一句是插话加上命令被停下的说明',
    )
    const said = pz.messages.findIndex((m) => m.role === 'user' && m.text === '推送远端')
    const after = pz.messages.slice(said + 1)
    assert.ok(
      pz.messages.some((m) => m.tools.some((x) => x.label === '为了马上处理新消息，停下了正在执行的命令')),
      '回复里标出停下了命令',
    )
    assert.ok(
      after.some((m) => m.role === 'agent' && m.text.includes('好的，马上推送')),
      '回复排在插话后面',
    )
    step('插话被长命令挡着（Pi）：停下命令，插话马上交给 Pi，这一轮照常完成')

    // ---- 额度：Codex 主动查，Claude Code 用执行时收到的 ----
    const cl = await call('GET', '/clis/codex/limits')
    assert.deepEqual(
      cl.windows.map((w) => [w.id, w.usedPercent]),
      [
        ['five_hour', 42],
        ['seven_day', 7],
      ],
    )
    assert.equal(cl.plan, 'plus')
    const al = await call('GET', '/clis/claude/limits')
    assert.deepEqual(
      al.windows.map((w) => [w.id, w.usedPercent]),
      [
        ['five_hour', 25],
        ['seven_day', 50],
      ],
    )
    const sk = await call('GET', `/clis/codex/skills?projectId=${project.id}`)
    assert.deepEqual(
      sk.map((x) => x.name),
      ['fake-skill'],
    )
    assert.ok(Array.isArray(await call('GET', '/clis/claude/skills')))
    step('额度：Codex 读 account/rateLimits，Claude Code 用 rate_limit_event；Skill 列表')

    // ---- 压缩上下文 ----
    await call('POST', `/tasks/${a.id}/compact`)
    a = await waitDone(a.id)
    assert.equal(calls().at(-1).op, 'compact', 'Codex 用 thread/compact/start')
    const compactTool = (x) =>
      x.messages.flatMap((m) => (m.role === 'agent' ? m.tools : [])).find((t) => t.kind === 'compact')
    assert.ok(compactTool(a), '压缩显示成回复里的一次工具调用')
    assert.ok(!a.messages.some((m) => m.role === 'system' && m.text === '已压缩上下文'), '不插系统消息把回复切开')
    await call('POST', `/tasks/${b.id}/compact`)
    b = await waitDone(b.id)
    assert.equal(calls().at(-1).input, '/compact', 'Claude Code 用 /compact')
    assert.match(compactTool(b).label, /9\.0k/, '写明压缩前的大小（compact_boundary 的 pre_tokens）')
    let cc = await chatWith({ cli: 'commandcode' }, '第一件事')
    cc = await waitDone(cc.id)
    await call('POST', `/tasks/${cc.id}/compact`)
    cc = await waitDone(cc.id)
    assert.ok(calls().at(-1).input.includes('整理成一份摘要'), 'Command Code 写摘要')
    await call('POST', `/tasks/${cc.id}/messages`, { text: '接着做' })
    cc = await waitDone(cc.id)
    let c = calls().at(-1)
    assert.ok(!c.args.includes('--resume'), '压缩后开新会话')
    assert.ok(c.input.includes('之前对话的摘要') && c.input.includes('接着做'), '新会话带上摘要')
    // 撤回到插话那条：会话里截不到两条中间，留下的对话按文字带。这时压缩不能去压一个空会话，不然前面的全忘了
    const wedge = a.messages.find((m) => m.role === 'user' && m.text === '顺便看看测试')
    await call('POST', `/tasks/${a.id}/rewind`, { messageId: wedge.id })
    await call('POST', `/tasks/${a.id}/compact`)
    a = await waitDone(a.id)
    assert.equal(a.status, 'done')
    c = calls().at(-1)
    assert.ok(!c.op && /之前的对话[^]*SLOW 插话 codex[^]*整理成一份摘要/.test(c.input), '按带过来的文字写摘要')
    await call('POST', `/tasks/${a.id}/messages`, { text: '撤回压缩后接着做' })
    a = await waitDone(a.id)
    assert.match(calls().at(-1).input, /之前对话的摘要[^]*撤回压缩后接着做/, '下一轮带上摘要')
    step('压缩上下文：Codex 用 thread/compact/start，Claude Code 用 /compact，Command Code 写摘要后开新会话')

    // 回复完停在等下一句（保活，status 仍是 running）时也能压缩：先关掉等着的进程再压缩，不报「正在执行」
    {
      let kp = await call('POST', '/tasks', {
        projectId: project.id,
        mode: 'chat',
        agentId: def.id,
        cli: 'commandcode',
        askUser: false,
        prompt: '保活里压缩',
      })
      await call('POST', `/tasks/${kp.id}/seen`, {})
      await call('POST', `/tasks/${kp.id}/presence`, { viewerId: 'e2e-compact-keep', active: true })
      for (let i = 0; i < 120 && !kp.awaitingUser; i++) {
        await sleep(100)
        kp = await call('GET', `/tasks/${kp.id}`)
      }
      assert.ok(kp.awaitingUser && !kp.working, '第一轮回复完停在等下一句上')
      // 留着的进程收到的「/命令」：以前原样交过去（只有 13 个字），CLI 不认识面板的内置命令
      await call('POST', `/tasks/${kp.id}/messages`, { text: '/explain 登录流程' })
      const got = await waitFor(
        async () => {
          const x = await call('GET', `/tasks/${kp.id}`)
          const last = x.messages.at(-1)
          return x.awaitingUser && !x.working && last.role === 'agent' && x.messages.at(-2)?.role === 'user'
            ? last
            : null
        },
        { label: '保活里的 /explain 答完', timeout: 20000 },
      )
      assert.ok(Number(/收到 (\d+) 个字符/.exec(got.text)?.[1]) > 100, `交给 CLI 的是展开后的要求：${got.text}`)
      const before = calls().length
      await call('POST', `/tasks/${kp.id}/compact`)
      kp = await waitFor(
        async () => {
          const x = await call('GET', `/tasks/${kp.id}`)
          return calls()
            .slice(before)
            .some((y) => y.input?.includes('整理成一份摘要')) && !x.working
            ? x
            : null
        },
        { label: '保活中压缩完', timeout: 20000 },
      )
      await call('POST', `/tasks/${kp.id}/presence`, { viewerId: 'e2e-compact-keep', active: false })
      await waitDone(kp.id, 20000)
    }
    step('保活等下一句：内置的 /命令 照样展开；压缩时先关掉等着的进程')

    // 答完停在等下一句（页面开着、进程留着，status 仍是 running）时撤回、分叉：这时没有在执行，不能说「正在执行」。
    // 一个进程连着处理了好几条，每条都要记下自己在会话里的位置，截的地方才对
    {
      const resting = (id, text) =>
        waitFor(
          async () => {
            const x = await call('GET', `/tasks/${id}`)
            const at = x.messages.findIndex((m) => m.role === 'user' && m.text === text)
            return x.awaitingUser && !x.working && x.messages.slice(at + 1).some((m) => m.role === 'agent') ? x : null
          },
          { label: `「${text}」答完停在等下一句`, timeout: 20000 },
        )
      const viewer = 'e2e-rewind-keep'
      let kr = await call('POST', '/tasks', {
        projectId: project.id,
        mode: 'chat',
        agentId: '',
        cli: 'claude',
        askUser: false,
        prompt: '留着进程问一',
      })
      await call('POST', `/tasks/${kr.id}/seen`, {})
      await call('POST', `/tasks/${kr.id}/presence`, { viewerId: viewer, active: true })
      await resting(kr.id, '留着进程问一')
      const started = calls().length
      for (const text of ['留着进程问二（长一点）', '留着进程问三（再长一点点）']) {
        await call('POST', `/tasks/${kr.id}/messages`, { text })
        kr = await resting(kr.id, text)
      }
      assert.equal(calls().length, started, '三句都是同一个进程答的')
      const [k1, k2, k3] = kr.messages.filter((m) => m.role === 'user')
      assert.ok(k1.turn?.end && k2.turn?.end && k3.turn?.end, '同一个进程处理的每一条都记下了位置')
      assert.equal(new Set([k1, k2, k3].map((m) => m.turn.end)).size, 3, '各记各的，不是都记成最后一条')

      const kf = await call('POST', `/tasks/${kr.id}/fork`, { messageId: k1.id })
      assert.ok(!kf.awaitingUser && !kf.working && kf.status === 'done', '分叉出来的是停着的新对话')
      assert.ok((await call('GET', `/tasks/${kr.id}`)).awaitingUser, '分叉不动原对话，它的进程还留着')
      await call('POST', `/tasks/${kf.id}/messages`, { text: '分叉着问' })
      await waitDone(kf.id)
      const forkedAt = calls().at(-1).args
      assert.equal(forkedAt[forkedAt.indexOf('--resume-session-at') + 1], k1.turn.end, '从第一条的回复截断')

      const back = await call('POST', `/tasks/${kr.id}/rewind`, { messageId: k3.id })
      assert.equal(back.text, '留着进程问三（再长一点点）')
      assert.ok(!back.task.awaitingUser && back.task.status === 'done', '留着的进程先关掉，撤完是停着的')
      await call('POST', `/tasks/${kr.id}/messages`, { text: '改过的问三' })
      await resting(kr.id, '改过的问三')
      const rewoundAt = calls().at(-1).args
      assert.equal(rewoundAt[rewoundAt.indexOf('--resume-session-at') + 1], k2.turn.end, '接着第二条的回复往下')

      // 审查也一样：先关掉留着的进程再开审查的一轮
      await call('POST', `/tasks/${kr.id}/review`)
      await waitFor(
        async () => calls().at(-1).input?.includes('审查') && !(await call('GET', `/tasks/${kr.id}`)).working,
        {
          label: '停在等下一句时开的审查跑完',
          timeout: 20000,
        },
      )
      // 真的在执行时照旧不行
      await call('POST', `/tasks/${kr.id}/messages`, { text: 'HANG 这句要跑很久' })
      await waitFor(async () => (await call('GET', `/tasks/${kr.id}`)).working, { label: '在执行', timeout: 10000 })
      for (const op of ['rewind', 'fork'])
        await assert.rejects(
          call('POST', `/tasks/${kr.id}/${op}`, { messageId: k1.id }),
          /正在执行/,
          `执行中不能 ${op}`,
        )
      await call('POST', `/tasks/${kr.id}/stop`, {})
      await call('POST', `/tasks/${kr.id}/presence`, { viewerId: viewer, active: false })
      await waitDone(kr.id, 20000)
    }
    step('答完停在等下一句时撤回、分叉、审查：撤回和审查先关掉留着的进程，分叉不动原对话，截的位置按各条自己的')

    // ---- CLI 收下消息后一直没有输出 ----
    // 先在对话里写一行「CLI 没有响应」的警告；再发消息时不再插进卡住的这一轮，而是停掉它、接回会话重开，
    // 没被处理的那条和新消息一起交过去
    let st = await chatWith({ cli: 'commandcode' }, 'STALL_ONCE 先做这件')
    const stallAlert = (x) => x.messages.find((m) => m.alert?.kind === 'no_response')
    st = await waitFor(
      async () => {
        const x = await call('GET', `/tasks/${st.id}`)
        return stallAlert(x) ? x : null
      },
      { label: '没有响应的警告', timeout: 15000 },
    )
    assert.equal(st.status, 'running', '只是警告，不自动停')
    assert.equal(stallAlert(st).alert.level, 'warn')
    assert.match(stallAlert(st).alert.detail, /STALL_ONCE 先做这件/, '原始信息里写着交给它的那条')
    const stalledSession = Object.values(st.sessions ?? {})[0]
    assert.ok(stalledSession, '卡住前已经拿到会话')
    const sentAt = Date.now()
    await call('POST', `/tasks/${st.id}/messages`, { text: '还在吗' })
    // 卡住的 CLI 不理会中断：直接结束进程，不等中断的宽限时间
    assert.ok(Date.now() - sentAt < 4000, `发消息不用等卡住的 CLI 收尾（用了 ${Date.now() - sentAt}ms）`)
    st = await waitDone(st.id)
    assert.equal(st.status, 'done')
    c = calls().at(-1)
    assert.equal(c.args[c.args.indexOf('--resume') + 1], stalledSession, '接回原来的会话')
    assert.ok(
      c.input.includes('一直没有回应') && c.input.includes('STALL_ONCE 先做这件') && c.input.includes('还在吗'),
      '没被处理的那条和新消息一起交过去',
    )
    assert.equal(st.messages.filter((m) => m.role === 'user' && m.text === '还在吗').length, 1, '对话里只显示新消息')
    assert.match(stallAlert(st).alert.resolved ?? '', /停掉了卡住的 Agent/, '警告那一行记下面板重启了它')
    assert.notEqual(st.stopReason, 'user', '不说成用户暂停')
    assert.ok(st.messages.at(-1).role === 'agent', '重开后有回复')
    step('CLI 收下消息后没有输出：先警告，下一条消息停掉它、接回会话重开并带上没处理的那条')

    // ---- 审查改动 ----
    await call('POST', `/tasks/${a.id}/review`)
    a = await waitDone(a.id)
    c = calls().at(-1)
    assert.equal(c.op, 'review')
    assert.deepEqual(c.reviewTarget, { type: 'uncommittedChanges' })
    assert.equal(a.messages.at(-1).text, '审查结论：没有发现问题。', '只显示审查结论')
    // 要比的分支得真有：没有的当场报错，不白跑一轮（21 分片里测）
    git('branch', 'review-base')
    await call('POST', `/tasks/${b.id}/review`, { base: 'review-base' })
    b = await waitDone(b.id)
    assert.ok(calls().at(-1).input.includes('请审查当前分支相对 review-base 的改动'))
    step('审查改动：Codex 用审查模式，其他 CLI 按审查的要求跑一轮')

    // ---- 分叉、撤回 ----
    // 先看各家 CLI 自己的分叉：项目关掉「新建对话默认开独立分支」，分叉出来的还在同一个目录，会话能原样分叉
    const {
      id: _pid,
      createdAt: _pc,
      updatedAt: _pu,
      ...projectBody
    } = (await call('GET', '/projects')).find((x) => x.id === project.id)
    await call('PUT', `/projects/${project.id}`, { ...projectBody, isolateByDefault: false })
    let f = await chatWith({ cli: 'claude' }, '第一问')
    f = await waitDone(f.id)
    await call('POST', `/tasks/${f.id}/messages`, { text: '第二问' })
    f = await waitDone(f.id)
    const [u1, u2] = f.messages.filter((m) => m.role === 'user')
    assert.ok(u1.turn?.end && u2.turn?.end, 'Claude Code 的每一轮记下最后一条回复的 uuid')
    let fk = await call('POST', `/tasks/${f.id}/fork`, { messageId: u1.id })
    assert.deepEqual(
      fk.messages.filter((m) => m.role === 'user').map((m) => m.text),
      ['第一问'],
      '分叉只带到这条消息和它的回复',
    )
    await call('POST', `/tasks/${fk.id}/messages`, { text: '分叉后' })
    fk = await waitDone(fk.id)
    c = calls().at(-1)
    const argAt = (k) => c.args[c.args.indexOf(k) + 1]
    assert.equal(argAt('--resume'), u1.turn.session)
    assert.ok(c.args.includes('--fork-session'))
    assert.equal(argAt('--resume-session-at'), u1.turn.end, '从第一轮的最后一条回复截断')
    assert.ok(!fk.rewind, '分叉后接上了新会话')
    const rw = await call('POST', `/tasks/${f.id}/rewind`, { messageId: u2.id })
    assert.equal(rw.text, '第二问', '撤回的内容交回去方便改')
    assert.deepEqual(
      rw.task.messages.filter((m) => m.role === 'user').map((m) => m.text),
      ['第一问'],
    )
    await call('POST', `/tasks/${f.id}/messages`, { text: '改过的第二问' })
    await waitDone(f.id)
    c = calls().at(-1)
    assert.equal(argAt('--resume-session-at'), u1.turn.end)
    // Codex：thread/fork 带上那一轮的 turn id
    let g = await chatWith({ cli: 'codex' }, '问 codex')
    g = await waitDone(g.id)
    const gu = g.messages.find((m) => m.role === 'user')
    assert.equal(gu.turn.id, 't1')
    const gk = await call('POST', `/tasks/${g.id}/fork`, { messageId: gu.id })
    await call('POST', `/tasks/${gk.id}/messages`, { text: '分叉后' })
    await waitDone(gk.id)
    assert.deepEqual(calls().at(-1).fork, { from: gu.turn.session, lastTurnId: 't1' })
    // Command Code：截在中间时开新会话，把留下的对话带上
    let h = await chatWith({ cli: 'commandcode' }, '甲问题')
    h = await waitDone(h.id)
    await call('POST', `/tasks/${h.id}/messages`, { text: '乙问题' })
    h = await waitDone(h.id)
    const hu = h.messages.filter((m) => m.role === 'user')
    await call('POST', `/tasks/${h.id}/rewind`, { messageId: hu[1].id })
    await call('POST', `/tasks/${h.id}/messages`, { text: '丙问题' })
    await waitDone(h.id)
    c = calls().at(-1)
    assert.ok(!c.args.includes('--resume'))
    assert.ok(c.input.includes('之前的对话') && c.input.includes('甲问题') && !c.input.includes('乙问题'))
    // 从最后一轮分叉可以直接用 --fork-session
    const hk = await call('POST', `/tasks/${h.id}/fork`, {
      messageId: (await call('GET', `/tasks/${h.id}`)).messages.filter((m) => m.role === 'user').at(-1).id,
    })
    await call('POST', `/tasks/${hk.id}/messages`, { text: '丁问题' })
    await waitDone(hk.id)
    c = calls().at(-1)
    assert.ok(c.args.includes('--resume') && c.args.includes('--fork-session'))
    step(
      '对话分叉、撤回：Claude Code 用 --resume-session-at，Codex 用 thread/fork，Command Code 截不了时带上之前的对话',
    )

    // 项目设置打开默认独立分支（isolateByDefault）时，分叉出来的对话自己开一个分支，不和原对话改同一个目录；
    // Codex 能跨目录续接（resumeAnyDir，0.177 实测）：换了目录也接着原来的会话，不把留下的对话重发一遍
    await call('PUT', `/projects/${project.id}`, { ...projectBody, isolateByDefault: true })
    const iso = await call('POST', `/tasks/${g.id}/fork`, { messageId: gu.id })
    assert.equal(iso.worktree?.state, 'active', '分叉出来的顶层对话开了自己的独立分支')
    assert.notEqual(iso.worktree.path, project.path)
    await call('POST', `/tasks/${iso.id}/messages`, { text: '分叉到分支后' })
    await waitDone(iso.id)
    c = calls().at(-1)
    assert.equal(c.cwd, iso.worktree.path, '在分叉出来的分支目录里执行')
    assert.ok(c.resume || c.fork?.from, '换了目录也接着原来的会话')
    assert.ok(!c.input.includes('之前的对话'), '接上了会话就不再带之前的对话')
    step('分叉的对话默认开自己的独立分支，换了目录也接着原来的会话')

    // 撤回连同文件一起撤（设计报告 Agent P0-2）：独立分支里的新对话第一轮写了 claude-output.txt，
    // 撤回第一条（以前不让撤）并撤销文件：对话清空、文件没了，下一轮从头开会话
    let rv = await call('POST', '/tasks', {
      projectId: project.id,
      mode: 'chat',
      agentId: '',
      cli: 'claude',
      prompt: '写个文件',
      isolate: true,
    })
    rv = await waitDone(rv.id)
    const out = path.join(rv.worktree.path, 'claude-output.txt')
    assert.ok(existsSync(out), '第一轮在分支目录里写了文件')
    rv = await waitFor(
      async () => {
        const x = await call('GET', `/tasks/${rv.id}`)
        return x.messages.some((m) => m.turnChanges?.files.length) ? x : null
      },
      { timeout: 10000, label: '第一轮记下了改动' },
    )
    const back = await call('POST', `/tasks/${rv.id}/rewind`, {
      messageId: rv.messages.find((m) => m.role === 'user').id,
      files: true,
    })
    assert.equal(back.ok, true)
    assert.equal(back.text, '写个文件', '撤回的内容交回去方便改')
    assert.equal(back.task.messages.length, 0, '第一条也能撤回：对话清空')
    assert.ok(!existsSync(out), '这一轮新建的文件跟着撤掉')
    await call('POST', `/tasks/${rv.id}/messages`, { text: '重新来' })
    await waitDone(rv.id)
    assert.ok(!calls().at(-1).args.includes('--resume'), '一轮都没留：从头开会话')
    step('撤回到第一条并撤销文件：对话清空、这几轮改的文件恢复、下一轮从头开会话')

    // ---- 自动压缩阈值：Claude Code 用环境变量，Codex 换算成 token 数 ----
    await call('PUT', '/settings', {
      ...settings,
      clis: {
        ...settings.clis,
        claude: cli({ defaultModel: 'sonnet', autoCompact: 70, autoCompactSet: true }),
        codex: cli({ autoCompact: 50 }),
      },
    })
    let z1 = await chatWith({ cli: 'claude' }, '自动压缩')
    await waitDone(z1.id)
    assert.equal(calls().at(-1).compactPct, '70')
    let z2 = await chatWith({ cli: 'codex' }, '自动压缩')
    await waitDone(z2.id)
    assert.ok(
      calls()
        .at(-1)
        .args.some((x) => /^model_auto_compact_token_limit=\d+$/.test(x)),
    )
    // 设置按合并存：开始时那份里没有「亲手选过」这一项，只把它交回去清不掉，要写明 false（设置页选「自动」也是这么存的）
    await call('PUT', '/settings', {
      ...settings,
      clis: { ...settings.clis, claude: { ...settings.clis.claude, autoCompactSet: false } },
    })
    // 没亲手选过：Claude 自家的模型不传，由 Claude Code 自己决定；别家的模型按默认的 70%
    const z3 = await chatWith({ cli: 'claude' }, '自动压缩默认值')
    await waitDone(z3.id)
    assert.equal(calls().at(-1).compactPct, undefined, '自家的模型不传百分比')
    const z4 = await chatWith({ cli: 'claude', model: 'deepseek-v4-flash' }, '自动压缩默认值')
    await waitDone(z4.id)
    assert.equal(calls().at(-1).compactPct, '70')
    step(
      '自动压缩阈值：Claude Code 用 CLAUDE_AUTOCOMPACT_PCT_OVERRIDE，Codex 用 model_auto_compact_token_limit；没选过时自家模型不传、别家 70%',
    )
  }

  // ---- 执行中发消息：立刻进对话，能交给 CLI 就实时送达；交不出去时这一轮结束后马上接着处理 ----
  {
    // Claude Code 能在执行中插话：发出去立刻是正常消息，并被交给正在跑的这一轮
    let q = await call('POST', '/tasks', {
      projectId: project.id,
      mode: 'chat',
      agentId: B.id,
      cli: 'claude',
      prompt: 'SLOW 执行中发消息',
    })
    await waitFor(() => calls().some((c) => c.input.includes('SLOW 执行中发消息')), { label: '任务开始执行' })
    const before = q.messages.length
    q = await call('POST', `/tasks/${q.id}/messages`, { text: '执行中补一句' })
    assert.equal('queue' in q, false, '不再有排队字段')
    assert.equal(q.messages.length, before + 1, '消息马上进对话')
    assert.equal(q.messages.at(-1).text, '执行中补一句')
    // 交付方式回传给前端：能插进当前这一轮就说清楚，不是只存个内部枚举值
    assert.equal(q.messages.at(-1).delivery?.how, 'steer', '插进当前这一轮的消息记下交付方式')
    assert.ok(Date.parse(q.messages.at(-1).delivery.at) > 0, '交付时间也记上')
    assert.equal(q.status, 'running', '这一轮还在跑')
    // Command Code 用常驻 RPC 的 turn/steer，同样立刻进对话
    let c = await call('POST', '/tasks', {
      projectId: project.id,
      mode: 'chat',
      agentId: '',
      cli: 'commandcode',
      prompt: 'SLOW 执行中发给命令行',
    })
    await waitFor(() => calls().some((c) => c.input.includes('SLOW 执行中发给命令行')), {
      label: '任务开始执行',
    })
    c = await call('POST', `/tasks/${c.id}/messages`, { text: '命令行也来一句' })
    assert.ok(
      c.messages.some((m) => m.role === 'user' && m.text === '命令行也来一句'),
      'Command Code 的消息也立刻进对话',
    )
    assert.equal(
      c.messages.find((m) => m.text === '命令行也来一句')?.delivery?.how,
      'steer',
      'Command Code 用 turn/steer 插进这一轮，交付方式也回传',
    )
    q = await waitDone(q.id)
    c = await waitDone(c.id)
    assert.equal(q.status, 'done')
    assert.equal(c.status, 'done')
    assert.ok(
      readLog(`${log}.steer`).some((x) => x.steered.some((s) => s.includes('执行中补一句'))),
      'Claude Code 收到了执行中发的消息',
    )
    // 既不能插话、也不用面板工具取补充的 CLI（自定义 CLI）：消息照样立刻进对话，
    // 这一轮完全结束后马上开始新一轮接着处理，不用用户再发一次
    let g = await call('POST', '/tasks', {
      projectId: project.id,
      mode: 'chat',
      agentId: '',
      cli: 'custom',
      prompt: 'SLOW 交不出去的消息',
    })
    const g0 = calls().filter((c) => c.kind === 'custom').length
    await waitFor(() => calls().filter((c) => c.kind === 'custom').length > g0, { label: '自定义 CLI 开始执行' })
    // CLI 正在跑长命令时连发两条：两条各自记下「这一轮结束后自动处理」，都会交给 CLI 处理
    const h1 = await call('POST', `/tasks/${g.id}/messages`, { text: '这一轮结束后处理这条' })
    const h2 = await call('POST', `/tasks/${g.id}/messages`, { text: '这一轮结束后处理另一条' })
    assert.equal(h1.messages.at(-1).text, '这一轮结束后处理这条', '交不出去的消息也立刻进对话')
    assert.equal(h1.messages.at(-1).delivery?.how, 'held', '这一轮收不下的记成「结束后自动处理」')
    assert.equal(h2.messages.at(-1).text, '这一轮结束后处理另一条')
    assert.equal(h2.messages.at(-1).delivery?.how, 'held', '第二条也一样记下交付方式')
    assert.equal(h2.status, 'running', '第一轮还没结束')
    // 第一轮结束后自动逐条开新一轮：等三轮都跑完（中间会短暂停在 done）
    const t1 = Date.now()
    for (;;) {
      g = await call('GET', `/tasks/${g.id}`)
      const users = g.messages.filter((m) => m.role === 'user').length
      const finished =
        g.status !== 'running' && users >= 3 && calls().filter((c) => c.kind === 'custom').length >= g0 + 3
      if (finished) break
      if (Date.now() - t1 > 40000) throw new Error('执行中收到的消息没有在下一轮接着处理')
      await sleep(100)
    }
    assert.equal(g.status, 'done')
    const texts = g.messages.filter((m) => m.role === 'user').map((m) => m.text)
    assert.deepEqual(
      texts,
      ['SLOW 交不出去的消息', '这一轮结束后处理这条', '这一轮结束后处理另一条'],
      '两条排队的消息都接着处理了，不重复记消息',
    )
    // 两条都被真的交给了 CLI：不是只记在对话里
    const seen = calls()
      .filter((c) => c.kind === 'custom')
      .map((c) => c.input)
      .join('\n')
    assert.ok(seen.includes('这一轮结束后处理这条'), '第一条排队的消息交给了 CLI')
    assert.ok(seen.includes('这一轮结束后处理另一条'), '第二条排队的消息也交给了 CLI')
    assert.deepEqual(
      g.messages.filter((m) => m.role === 'user').map((m) => m.delivery?.how),
      [undefined, 'next', 'next'],
      '排队消息被取走后，状态从「结束后自动处理」改成实际发生的事（按新的一轮处理）',
    )
    // 这一轮收不下的消息，用户又点了停止：标成「没送出去」，让用户知道要重发
    let x = await call('POST', '/tasks', {
      projectId: project.id,
      mode: 'chat',
      agentId: '',
      cli: 'custom',
      prompt: 'SLOW 停下前排队的消息',
    })
    const x0 = calls().filter((c) => c.kind === 'custom').length
    await waitFor(() => calls().filter((c) => c.kind === 'custom').length > x0, { label: '自定义 CLI 开始执行' })
    x = await call('POST', `/tasks/${x.id}/messages`, { text: '停止后要重发的这条' })
    assert.equal(x.messages.at(-1).delivery?.how, 'held', '先记成「结束后自动处理」')
    await call('POST', `/tasks/${x.id}/stop`)
    await waitFor(
      async () => {
        const now = await call('GET', `/tasks/${x.id}`)
        return now.messages.find((m) => m.text === '停止后要重发的这条')?.delivery?.how === 'lost' ? now : undefined
      },
      { timeout: 20000, label: '停止后排队消息标成没送出去' },
    )
    // 打断：停下当前这一轮马上处理
    let r = await call('POST', '/tasks', {
      projectId: project.id,
      mode: 'chat',
      agentId: B.id,
      prompt: 'SLOW 打断测试',
    })
    await waitFor(() => calls().some((c) => c.input.includes('SLOW 打断测试')), { label: '任务开始执行' })
    const t0 = Date.now()
    r = await call('POST', `/tasks/${r.id}/messages`, { text: '马上改做这个', interrupt: true })
    r = await waitDone(r.id, 10000)
    assert.ok(Date.now() - t0 < 8000, '打断后很快处理新的要求')
    assert.equal(r.status, 'done')
    assert.equal(r.messages.filter((m) => m.role === 'user').at(-1).text, '马上改做这个')
  }
  step('执行中发消息：立刻进对话并实时交给 CLI，不再有排队；也可以打断马上处理')

  // ---- 额度用完：按备用顺序换模型自动接着做（Agent 模式扩展 1） ----
  {
    const cur = await call('GET', '/settings')
    await call('PUT', '/settings', {
      ...cur,
      quotaResume: { waitReset: false, fallback: true, order: [{ cli: 'claude', model: 'quota-backup' }] },
    })
    const q0 = await call('POST', '/tasks', {
      projectId: project.id,
      mode: 'chat',
      agentId: '',
      cli: 'claude',
      prompt: 'QUOTA_OUT 额度用完',
    })
    const q = await waitFor(
      async () => {
        const now = await call('GET', `/tasks/${q0.id}`)
        return now.status === 'done' ? now : undefined
      },
      { timeout: 20000, label: '换备用模型后接着做完' },
    )
    assert.ok(
      q.messages.some((m) => m.role === 'system' && /按备用顺序换成/.test(m.text)),
      '对话里写明换成了什么',
    )
    const last = calls().at(-1)
    assert.equal(last.args[last.args.indexOf('--model') + 1], 'quota-backup', '接着做的那一轮用备用模型')
    assert.equal(q.quotaResume?.n, 1)
    await call('PUT', '/settings', cur)
  }
  step('额度用完：按备用顺序换模型自动接着做，对话里留一行')

  // ---- 对话中途换到别家供应商：对话里写一行，旧会话接不上就开新的，之前的对话带过去（设计稿 4 期） ----
  {
    const cur = await call('GET', '/settings')
    const api = (id, name) => ({
      id,
      name,
      apiKey: `sk-${id}`,
      protocol: 'anthropic',
      baseUrl: `http://127.0.0.1:9/${id}`,
      models: [`${id}-1`],
    })
    await call('PATCH', '/settings', { apis: [api('jia', '甲家'), api('yi', '乙家')] })
    const x = await call('POST', '/tasks', {
      projectId: project.id,
      mode: 'chat',
      agentId: '',
      cli: '',
      model: 'jia::jia-1',
      prompt: '先问甲家',
    })
    await waitDone(x.id)
    const at = calls().length
    await call('PATCH', `/tasks/${x.id}`, { model: 'yi::yi-1' })
    await call('POST', `/tasks/${x.id}/messages`, { text: '再问乙家' })
    const done = await waitDone(x.id)
    const lines = done.messages.filter((m) => m.role === 'system' && m.text.includes('乙家')).map((m) => m.text)
    assert.ok(
      lines.some((l) => l.includes('甲家')),
      '对话里写了从哪家换到哪家：' + lines.join('\n'),
    )
    const c = calls()
      .slice(at)
      .find((k) => k.input?.includes('再问乙家'))
    assert.deepEqual(c.apiEnv.anthropic.filter(Boolean), ['http://127.0.0.1:9/yi', 'sk-yi'])
    assert.ok(!c.args.includes('--resume'), '甲家的会话接不上，开新会话')
    assert.ok(c.input.includes('先问甲家'), '之前的对话带过去')
    await call('DELETE', `/tasks/${x.id}`)
    await call('PATCH', '/settings', { apis: cur.apis })
  }
  step('对话中途换到别家供应商：对话里写一行，开新会话并带上之前的对话，地址和密钥是新那家的')

  // ---- 供应商连不上：主供应商 503，第一个备用断网，换到第二个备用做完（设计稿 4 期） ----
  {
    const cur = await call('GET', '/settings')
    // 地址都指着本机没人听的端口：假 CLI 不连它，面板自己的小活（起标题）连不上也不往外发
    const api = (id, name, mark) => ({
      id,
      name,
      apiKey: 'sk-xxxx',
      protocol: 'anthropic',
      baseUrl: `http://127.0.0.1:9/${mark}`,
      models: [`${id}-1`],
    })
    await call('PATCH', '/settings', {
      apis: [api('main', '主供应商', 'down503'), api('bk', '备用一', 'downnet'), api('ok', '备用二', 'fine')],
      quotaResume: { fallback: true, order: ['bk::bk-1', 'ok::ok-1'].map((model) => ({ cli: '', model })) },
    })
    const s0 = await call('POST', '/tasks', {
      projectId: project.id,
      mode: 'chat',
      agentId: '',
      cli: '',
      model: 'main::main-1',
      prompt: '主供应商断了换备用',
    })
    const now = () => call('GET', `/tasks/${s0.id}`)
    const s = await waitFor(
      async () => {
        const x = await now()
        return x.status === 'done' ? x : undefined
      },
      {
        timeout: 40000,
        label: '换到能用的备用后做完',
        describe: async () => (await now()).messages.filter((m) => m.role === 'system').map((m) => m.text),
      },
    )
    const lines = s.messages.filter((m) => /按备用顺序换成/.test(m.text)).map((m) => m.text)
    assert.equal(lines.length, 2, lines.join('\n'))
    assert.match(lines[0], /^主供应商 连不上（503），按备用顺序换成 备用一 · bk-1 接着做/)
    assert.match(lines[1], /^备用一 连不上（网络错误），按备用顺序换成 备用二 · ok-1 接着做/)
    assert.equal(s.model, 'main::main-1', '对话自己选的模型没动')
    const last = calls().filter((c) => c.kind === 'claude' && c.apiEnv.anthropic[0]?.endsWith('/fine'))
    assert.ok(last.length, '做完的那一轮走的是备用二的接口')
    assert.equal(last.at(-1).args[last.at(-1).args.indexOf('--model') + 1], 'ok-1')
    // 点「换回去」：改道清掉，用回原来选的
    await call('PATCH', `/tasks/${s0.id}`, { clearSwaps: true })
    assert.equal((await now()).quotaResume?.swaps, undefined)
    await call('DELETE', `/tasks/${s0.id}`)
    await call('PATCH', '/settings', { apis: cur.apis, quotaResume: cur.quotaResume })
  }
  step('主供应商 503、备用一断网：按顺序换到能用的做完，对话里各写一行；能换回去')
})
