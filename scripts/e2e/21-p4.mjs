/**
 * 端到端测试分片：P4 项目。用真的 p4d（server/vcs/fixtures/real-p4.ts：临时目录、只听 127.0.0.1，用完删掉），
 * 假 CLI 照真的 Claude Code / Codex 那样改文件（scripts/fake-cli/edits.mjs：先问钩子，只读的写不动）。
 *
 * 本机没有 p4d 时整片跳过、汇总里写明没测；要测：npm run test:p4 -- --install。
 * 和其他分片并行跑：每个分片自己有临时数据目录、假 CLI 日志、端口和服务（见 harness.mjs），互不影响。
 */
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { runShard, skipShard } from './harness.mjs'
import { noP4, startP4Sample } from '../../server/vcs/fixtures/real-p4.ts'

const NAME = 'P4 项目'
if (noP4) skipShard(NAME, noP4)

// 本机自己的 P4 设置（P4PORT、P4CLIENT……）不能带进服务：只连这里起的
for (const k of Object.keys(process.env)) if (/^P4/i.test(k)) delete process.env[k]
const { p4, me, mate, project: dir } = await startP4Sample()
const { PATH, P4CONFIG, P4ENVIRO, P4TICKETS } = p4.env
const env = {
  ...{ PATH, P4CONFIG, P4ENVIRO, P4TICKETS },
  // 只让 EDITS 改文件：假 CLI 平时顺手写的那个文件不经过钩子
  FAKE_NO_OUTPUT_FILE: '1',
  // 服务器不回话时一条 p4 最多等这么久（平时一分钟）
  AGENT_PANEL_VCS_TIMEOUT_MS: '5000',
}

const run = async (api) => {
  const {
    call,
    calls,
    waitDone,
    waitFor,
    waitTask,
    step,
    putSettings,
    createAgents,
    createWorkflow,
    log,
    readLog,
    tmp,
  } = api
  await putSettings()
  // 工具后的钩子、Codex 的钩子都按 CLI 版本装：假 CLI 默认报 0.0.1，这里报一个两家都够的
  writeFileSync(`${log}.ver`, '2.1.300')
  await call('GET', '/clis?refresh=1')
  const { A, B, C } = await createAgents()
  const { wf } = await createWorkflow(A, B, C)
  const project = await call('POST', '/projects', {
    name: 'P4 项目',
    description: '',
    path: dir,
    categoryId: '',
    workflowId: wf.id,
    childIsolation: 'claim',
  })

  let seq = 0
  /** 写一份清单，返回任务里的标记和取结果的函数 */
  const script = (steps, merge) => {
    const file = path.join(tmp, `edits-${++seq}.json`)
    writeFileSync(file, JSON.stringify({ steps, merge }))
    return {
      mark: `EDITS(${file})`,
      did: () => readLog(`${log}.did`).filter((x) => x.script === path.basename(file)),
    }
  }
  /** 开一个对话（或在 id 这个对话里接着说），让它照 steps 做，等这一轮结束 */
  const turn = async (label, steps, { cli = 'claude', id } = {}) => {
    const s = script(steps)
    const text = `${label} ${s.mark}`
    if (id) await call('POST', `/tasks/${id}/messages`, { text })
    else {
      const base = { projectId: project.id, mode: 'chat', agentId: '', cli, askUser: false }
      id = (await call('POST', '/tasks', { ...base, prompt: text })).id
    }
    const t = await waitDone(id, 60000)
    const did = s.did()
    assert.equal(did.length, steps.length, `${label}：${steps.length} 步都做了 ${JSON.stringify(did)}`)
    return { t, id, did }
  }
  const say = (x) => JSON.stringify(x)
  const allOk = (did) =>
    assert.deepEqual(
      did.filter((x) => x.error || x.deny),
      [],
      say(did),
    )
  /** 第 i 步里钩子补给模型的话；改 Lua、C++ 时一起带来的代码规范全文去掉 */
  const notes = (did, i = 0) => did[i].notes.join('\n').replace(/<skill [\s\S]*<\/skill>/, '')
  /** 两段用例之间把工作区收拾干净：没提交的改动全部还原，新加的文件删掉 */
  const clean = () => me.p4(['revert', '-w', '//...'])
  const split = (descriptions, files) => ({ panel: 'p4_split_changelists', args: { descriptions, files } })
  const descOf = (cl) => /^Description:\s+(.*)/m.exec(me.must(['change', '-o', cl]))[1]

  // ---- 改已有文件 ----
  for (const [cli, file] of [
    ['claude', 'Source/Hero.cpp'],
    ['codex', 'Config/配置@2x#1%.txt'],
  ]) {
    const { t, did } = await turn('改一个文件', [{ file, text: `改过 ${cli}\n` }], { cli })
    assert.equal(t.status, 'done', say(t.error))
    allOk(did)
    assert.match(notes(did), /已自动 p4 edit/)
    assert.equal(me.opened()[`Game/${file}`], 'edit')
    assert.equal(me.read(`Game/${file}`).toString(), `改过 ${cli}\n`)
    assert.deepEqual(
      t.changes.map((x) => x.path),
      [file],
    )
  }
  step('改已有文件：Claude Code 和 Codex 都是先签出再改，特殊文件名也认得')

  // ---- 新建、删除、改名 ----
  for (const cli of ['claude', 'codex']) {
    clean()
    const made = `Script/新文件@${cli}.lua`
    const [gone, old] = ['Script/main - 副本.lua', 'Source/Win.cpp']
    const { did } = await turn(
      '新建、删除、改名',
      [
        { file: made, text: 'return 2\n' },
        { run: `p4 delete "${gone}"` },
        { run: `p4 edit "${old}" && p4 move "${old}" "${old}.new"` },
        { file: `${old}.new`, text: '改名以后接着改\n' },
        // 标了删除又写回来：要改记成对原文件的改动，不然提交时新内容会丢
        { file: gone, text: 'return 3\n' },
      ],
      { cli },
    )
    allOk(did)
    assert.deepEqual(me.opened(), {
      [`Game/${made}`]: 'add',
      [`Game/${gone}`]: 'edit',
      [`Game/${old}`]: 'move/delete',
      [`Game/${old}.new`]: 'move/add',
    })
    assert.match(notes(did, 4), /标着删除还没提交，又有了新内容/)
  }
  clean()
  step('新建自动进 P4，删除、改名后接着改都记对；标了删除又写回来的改记成改动')

  // ---- 同一个项目两个对话，各分到自己的 changelist ----
  {
    const [cpp, lua] = ['Source/Hero.cpp', 'Script/main.lua']
    const [x, y] = await Promise.all([
      turn('改血量', [{ file: cpp, text: 'int Hp = 200;\n' }]),
      turn('改脚本', [{ file: lua, text: 'return 9\n' }], { cli: 'codex' }),
    ])
    allOk([...x.did, ...y.did])
    assert.deepEqual(me.opened(), { [`Game/${cpp}`]: 'edit', [`Game/${lua}`]: 'edit' })
    const a = await turn('分 changelist', [split({ 'C++': '血量改成 200' }, [cpp])], { id: x.id })
    const b = await turn('分 changelist', [split({ Lua: '脚本返回 9' }, [lua])], { id: y.id })
    allOk([...a.did, ...b.did])
    const now = me.opened()
    const [ca, cb] = [now[`Game/${cpp}`], now[`Game/${lua}`]].map((v) => /^edit@(\d+)$/.exec(v)?.[1])
    assert.ok(ca && cb && ca !== cb, say(now))
    assert.deepEqual([descOf(ca), descOf(cb)], ['[C++] 血量改成 200', '[Lua] 脚本返回 9'])
    // 分好以后接着改：留在自己的 changelist 里，不回到默认的
    allOk((await turn('再改一次', [{ file: cpp, text: 'int Hp = 300;\n' }], { id: x.id })).did)
    assert.deepEqual(me.opened(), now)
  }
  step('两个对话同时改不同文件：各进各的 changelist，分好以后接着改也不串')

  // ---- 同事先提交 ----
  clean()
  {
    const [cpp, asset] = ['Source/Hero.cpp', 'Content/Hero.uasset']
    const have = () => me.must(['have', '//...'])
    const before = have()
    const old = me.read(`Game/${cpp}`).toString()
    // 改到一半同事提交了：状态里写明落后，分 changelist 照做、提醒提交前要更新，面板自己不更新
    const { id, did } = await turn('加耐力', [{ file: cpp, text: `${old}int Sp = 10;\n` }])
    allOk(did)
    mate.submit({ [`Game/${cpp}`]: `// 同事加的\n${old}` }, '同事改 Hero.cpp')
    const r = await turn('看状态、分好', [{ panel: 'vcs_status' }, split({ 'C++': '加耐力' }, [cpp])], { id })
    allOk(r.did)
    assert.match(r.did[0].output, /Source\/Hero\.cpp .*落后：本地 #1 \/ 库里 #2/)
    assert.match(r.did[1].output, /提交前要先 sync 并 resolve/)
    // 用户要它提交：P4 不让，原话在命令输出里；用户说更新合并以后再提交就行，两边的改动都在
    const cl = /@(\d+)/.exec(me.opened()[`Game/${cpp}`])[1]
    const no = (await turn('提交', [{ run: `p4 submit -c ${cl}` }], { id })).did[0]
    assert.match(`${no.error} ${no.output}`, /退出码 1 .*must resolve before submitting/s)
    // 资源没法合并，落后时先拦一次；用户说不管直接改，再改就放行。从头到尾没有更新过本地文件
    mate.submit({ [`Game/${asset}`]: Buffer.from([1, 2, 3, 0, 255]) }, '同事改资源')
    const c = await turn('改资源', [{ file: asset, text: '新资源' }])
    assert.match(c.did[0].deny, /没法合并的资源文件.*Hero\.uasset（本地 #1，最新 #2）.*问用户/)
    assert.equal(me.opened()[`Game/${asset}`], undefined)
    allOk((await turn('不管，直接改', [{ file: asset, text: '新资源' }], { id: c.id })).did)
    assert.equal(me.opened()[`Game/${asset}`], 'edit')
    assert.equal(have(), before)
    const merge = { run: `p4 sync ${cpp} && p4 resolve -am ${cpp} && p4 submit -c ${cl}` }
    allOk((await turn('更新、合并、再提交', [merge], { id })).did)
    assert.equal(me.depot(`Game/${cpp}`), `// 同事加的\n${old}int Sp = 10;\n`)
  }
  step('同事先提交：状态写明落后、不自动更新；资源先拦一次问用户；合并以后能提交')

  // ---- 服务器断线、不回话、很慢 ----
  clean()
  {
    // 不设只读的、新建的：没签出也写得进去；只读的写不动
    const [open, ro, fresh] = ['Config/Local.ini', 'Source/Win.cpp', 'Script/断线.lua']
    await p4.down()
    const x = await turn('断线时改文件', [
      { file: open, text: '断线时改的\n' },
      { file: fresh, text: 'return 0\n' },
      { file: ro, text: 'int c;\n' },
      { panel: 'vcs_status' },
    ])
    assert.equal(x.t.status, 'done', '连不上 P4 时对话照常做完')
    allOk(x.did.slice(0, 2))
    for (const i of [0, 1, 2])
      assert.match(notes(x.did, i), /P4 服务器现在连不上（[^）]*Connect to server failed.*这次没签出/)
    assert.match(x.did[2].error, /EACCES/)
    assert.match(x.did[3].output, /问 P4 失败：.*Connect to server failed.*只是面板记下的改动/)
    await p4.up()
    const back = [
      { file: open, text: '恢复以后改的\n' },
      { file: fresh, text: 'return 1\n' },
    ]
    allOk((await turn('服务器恢复了，接着改', back, { id: x.id })).did)
    assert.deepEqual(me.opened(), { [`Game/${open}`]: 'edit', [`Game/${fresh}`]: 'add' })
    clean()

    // 收了连接不回话：只等第一次，后面的改动马上放行；用户或 Agent 问通一次就恢复，不用等满 45 秒
    let from = p4.calls().length
    p4.hang()
    const h = await turn(
      '服务器不回话时改文件',
      [
        { file: open, text: '1\n' },
        { file: open, text: '2\n' },
        { file: fresh, text: 'return 2\n' },
      ],
      { cli: 'codex' },
    )
    p4.resume()
    assert.equal(h.t.status, 'done')
    allOk(h.did)
    assert.match(notes(h.did), /P4 服务器现在连不上（p4 fstat：超时没有结束）/)
    assert.match(notes(h.did, 1), /服务器刚才一直没有响应，先不等了/)
    assert.equal(p4.calls(from).length, 1, `不回话时只等了一条命令 ${say(p4.calls(from))}`)
    allOk((await turn('恢复了', [{ panel: 'vcs_status' }, ...back], { id: h.id })).did)
    assert.deepEqual(me.opened(), { [`Game/${open}`]: 'edit', [`Game/${fresh}`]: 'add' })
    clean()

    // 每条命令都慢一秒多：照样签出，不多跑命令
    from = p4.calls().length
    p4.slow(1200)
    const w = await turn('很慢的时候改文件', [{ file: ro, text: 'int d;\n' }])
    p4.slow(0)
    allOk(w.did)
    assert.match(notes(w.did), /已自动 p4 edit/)
    assert.deepEqual(
      p4.calls(from).map((c) => c.find((v) => !v.startsWith('-'))),
      ['fstat', 'edit'],
    )
  }
  step('服务器断线、不回话、很慢：对话照常做完，写明没签出和原因，恢复以后又能自动签出')

  // ---- 子对话：评审、分 changelist、父对话验收 ----
  clean()
  {
    const [lua, asset, other] = ['Script/main.lua', 'Content/Hero.uasset', 'Source/Hero.cpp']
    me.must(['sync', '-q', me.at(`Game/${asset}`)])
    // 另一个对话打开着的文件：子对话收尾时不能一起分走
    allOk((await turn('另一个对话', [{ file: other, text: 'int Hp = 1;\n' }])).did)
    const { id: parentTaskId } = await turn('父对话', [])
    const s = script(
      [
        { file: lua, text: 'return 100\n' },
        { file: asset, text: '子对话改的资源' },
      ],
      [{ panel: 'vcs_status' }, split({ Lua: '脚本返回 100', Other: '换主角资源' })],
    )
    const base = { projectId: project.id, mode: 'chat', agentId: '', cli: 'claude', parentTaskId }
    const kid = await call('POST', '/tasks', { ...base, prompt: `改脚本和资源 ${s.mark}` })
    // 一轮结束面板会马上提醒它收尾、又开一轮：等这一轮空下来再说
    const finish = () =>
      call('POST', `/tasks/${kid.id}/messages`, { text: '做完了就 SUBMIT_MERGE' }).then(
        () => true,
        (e) => assert.match(String(e), /正在执行/),
      )
    await waitFor(finish, { timeout: 60000, label: '子对话空下来' })
    const done = await waitTask(kid.id, (t) => t.resolved, 60000)
    allOk(s.did())
    assert.deepEqual(done.changes.map((x) => x.path).sort(), [asset, lua])
    // 评审拿到的是和库里比的差异；二进制的没有文字差异，按名字列出来
    const review = calls().find((c) => c.input.includes('## 要评审的改动')).input
    const diff = review.slice(review.indexOf('## 要评审的改动'))
    assert.match(diff, /-local M = \{\}[\s\S]*\+return 100/)
    assert.match(diff, /Hero\.uasset/)
    assert.doesNotMatch(diff, /Hero\.cpp/)
    // 只分自己改的，一类一个；另一个对话的还在原处
    const now = me.opened()
    const [cl, ca] = [now[`Game/${lua}`], now[`Game/${asset}`]].map((v) => /^edit@(\d+)$/.exec(v)?.[1])
    assert.ok(cl && ca && cl !== ca, say(now))
    assert.deepEqual([descOf(cl), descOf(ca)], ['[Lua] 脚本返回 100', '[Other] 换主角资源'])
    assert.equal(now[`Game/${other}`], 'edit')
    const last = done.plans.at(-1).steps.at(-1)
    assert.deepEqual([last.wrapUp, last.status], ['p4', 'done'], say(last))
  }
  // 从头到尾只有上面用户点名的那几条更新、提交：面板自己从不 sync、submit
  const ran = p4.calls().map((c) => c.find((v) => !v.startsWith('-')))
  assert.deepEqual(
    ran.filter((c) => ['sync', 'submit', 'reconcile'].includes(c)),
    ['submit', 'sync', 'submit'],
  )
  step('子对话在 P4 项目里收尾：评审看得到差异，按类型分进自己的 changelist，父对话验收后完成')
}

await runShard(NAME, run, { env })
