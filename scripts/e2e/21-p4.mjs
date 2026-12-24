/**
 * 端到端测试分片：P4 项目。真的 p4d 和假 CLI 怎么搭见 ./p4-project.mjs；每轮改动的卡片和撤销在 22-p4-turns.mjs。
 *
 * 本机没有 p4d 时整片跳过、汇总里写明没测；要测：npm run test:p4 -- --install。
 * 和其他分片并行跑：每个分片自己有临时数据目录、假 CLI 日志、端口和服务（见 harness.mjs），互不影响。
 */
import assert from 'node:assert/strict'
import path from 'node:path'
import { openOutsideCli } from './outside-cli.mjs'
import { runP4Shard } from './p4-project.mjs'

await runP4Shard('P4 项目', async (api) => {
  const { call, calls, waitFor, waitTask, step, p4, me, mate, project, script, turn, say, allOk, notes, clean } = api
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
    const [cpp, header, lua, hand] = ['Source/Hero.cpp', 'Source/Hero.h', 'Script/main.lua', 'Content/Hero.uasset']
    // 用户自己在 P4V 里打开的，哪个对话都没碰过
    me.must(['edit', me.at(`Game/${hand}`)])
    const [x, y] = await Promise.all([
      // 命令改的也是它自己的
      turn('改血量', [
        { file: cpp, text: 'int Hp = 200;\n' },
        { run: 'f=Source/Hero; p4 edit $f.h && echo "// hp" >> $f.h' },
      ]),
      turn('改脚本', [{ file: lua, text: 'return 9\n' }], { cli: 'codex' }),
    ])
    allOk([...x.did, ...y.did])
    // 没写 files：只分自己改过的，别的对话的、用户自己打开的留在原处，说明是谁的
    const a = await turn('分 changelist', [split({ 'C++': '血量改成 200', Lua: '不该用上' })], { id: x.id })
    assert.deepEqual([me.opened()[`Game/${lua}`], me.opened()[`Game/${hand}`]], ['edit', 'edit'], say(a.did))
    assert.match(
      a.did[0].output,
      /2 个不是这个对话改的，没动[\s\S]*「改脚本[^」]*」改过：\S*main\.lua[\s\S]*不清楚是谁[^\n]*Hero\.uasset/,
    )
    const b = await turn('分 changelist', [split({ Lua: '脚本返回 9' })], { id: y.id })
    allOk([...a.did, ...b.did])
    const now = me.opened()
    const [ca, cb] = [now[`Game/${cpp}`], now[`Game/${lua}`]].map((v) => /^edit@(\d+)$/.exec(v)?.[1])
    assert.ok(ca && cb && ca !== cb, say(now))
    assert.deepEqual([now[`Game/${header}`], now[`Game/${hand}`]], [`edit@${ca}`, 'edit'])
    // 都不是自己的：什么都不动，写进 files 才分
    const none = await turn('再分一次', [split({ 'C++': '不该用上' })], { id: x.id })
    assert.match(none.did[0].output, /都不是这个对话改的[\s\S]*Hero\.uasset/)
    assert.deepEqual(me.opened(), now)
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

  // ---- 面板外的 Agent 分 changelist：外面没有「这次改了哪些」的账，只动点了名的 ----
  {
    clean()
    const [cpp, lua, hand] = ['Source/Hero.cpp', 'Script/main.lua', 'Content/Hero.uasset']
    for (const f of [cpp, lua, hand]) me.must(['edit', me.at(`Game/${f}`)])
    await call('POST', '/mounts/mount', { cli: 'codex' })
    const { dataDir, homeDir } = api
    // 在子目录里开的会话：相对路径按它自己的目录算
    const cli = await openOutsideCli('codex', { dataDir, homeDir, cwd: path.join(project.path, 'Source') })
    try {
      const go = (args) => cli.call('p4_split_changelists', args)
      const blind = await go({ descriptions: { 'C++': '改血量' } })
      assert.ok(blind.isError && /写进 files/.test(blind.text), blind.text)
      const some = await go({
        descriptions: { 'C++': '改血量', Lua: '改脚本' },
        files: ['Hero.cpp', '../Script/main.lua'],
      })
      assert.ok(!some.isError, some.text)
      const now = me.opened()
      const [ca, cb] = [now[`Game/${cpp}`], now[`Game/${lua}`]].map((v) => /^edit@(\d+)$/.exec(v)?.[1])
      assert.ok(ca && cb && ca !== cb, say(now))
      assert.deepEqual([descOf(ca), descOf(cb), now[`Game/${hand}`]], ['[C++] 改血量', '[Lua] 改脚本', 'edit'])
    } finally {
      cli.close()
    }
    await call('POST', '/mounts/unmount', { cli: 'codex' })
  }
  step('面板外的 Agent 分 changelist：没点名文件就不动，点了名的按类型分好，别的留在原处')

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
  // 从头到尾只有上面用户点名的那几条更新、提交：面板自己从不 sync、submit；reconcile 只问不改（-n，收尾时看命令改了哪些文件）
  const ran = p4
    .calls()
    .filter((c) => !c.includes('-n'))
    .map((c) => c.find((v) => !v.startsWith('-')))
  assert.deepEqual(
    ran.filter((c) => ['sync', 'submit', 'reconcile'].includes(c)),
    ['submit', 'sync', 'submit'],
  )
  step('子对话在 P4 项目里收尾：评审看得到差异，按类型分进自己的 changelist，父对话验收后完成')
})
