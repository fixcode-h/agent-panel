/**
 * 端到端测试分片：P4 项目每一轮的改动卡片——改了哪些、差异、撤一个文件、撤一轮、撤回到一条消息（ADR 0112）。
 * 真的 p4d 和假 CLI 怎么搭见 ./p4-project.mjs；git 项目同样的流程在 03-chat、16-shared-dir。
 *
 * 本机没有 p4d 时整片跳过、汇总里写明没测；要测：npm run test:p4 -- --install。
 */
import assert from 'node:assert/strict'
import { existsSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { runP4Shard } from './p4-project.mjs'

await runP4Shard('P4 每轮改动', async (api) => {
  const { call, waitFor, step, p4, me, dir, project, script, turn, say, allOk, clean, waitTask, dataDir } = api
  const at = (f) => path.join(dir, f)
  const bytes = (f) => (existsSync(at(f)) ? me.read(`Game/${f}`).toString('latin1') : null)
  const readOnly = (f) => !(statSync(at(f)).mode & 0o200)
  const post = (url, body) => call('POST', `/tasks/${url}`, body)
  const list = (files) => files.map((f) => `${f.path} +${f.add} -${f.del}`).sort()

  /** 最后一轮的改动卡片：收尾在后台做，等它记上。返回消息 id 和内容 */
  const card = async (id) => {
    const t = await waitFor(
      async () => {
        const tk = await call('GET', `/tasks/${id}`)
        const last = tk.messages.filter((m) => m.role === 'agent').at(-1)
        return last?.turnChanges ? { msg: last.id, ...last.turnChanges } : undefined
      },
      { label: '改动卡片' },
    )
    return t
  }
  const diff = async (id, c, f) =>
    (await call('GET', `/tasks/${id}/turn-diff?msg=${c.msg}&path=${encodeURIComponent(f)}`)).diff
  /** 还没提交的改动里没有东西，这几个文件和开始时一字不差、照旧只读 */
  const asBefore = (was) => {
    assert.deepEqual(me.opened(), {})
    for (const [f, b] of Object.entries(was)) {
      assert.equal(bytes(f), b, f)
      if (b !== null) assert.ok(readOnly(f), `${f} 还是只读的`)
    }
  }

  // ---- 两家 CLI：改、新建、删除、改名，看差异，撤一轮 ----
  const [cpp, lua, win, gone] = ['Source/Hero.cpp', 'Script/main.lua', 'Source/Win.cpp', 'Script/main - 副本.lua']
  const hp = bytes(cpp).replace('Hp = 100', 'Hp = 200')
  for (const cli of ['claude', 'codex']) {
    const was = {
      [cpp]: bytes(cpp),
      [win]: bytes(win),
      [gone]: bytes(gone),
      'Script/new.lua': null,
      'Source/W2.cpp': null,
    }
    const made = { file: 'Script/new.lua', text: 'return 1\nreturn 2\n' }
    const { id, did } = await turn(
      '一轮改好几个',
      cli === 'codex'
        ? // Codex 一个补丁改完：改、新建、改名并改内容、删除
          [
            {
              patch: [
                { file: cpp, text: hp },
                made,
                { file: win, to: 'Source/W2.cpp', text: 'int a;\r\nint c;\r\n' },
                { file: gone, delete: true },
              ],
            },
          ]
        : // Claude Code 没有删除、改名的工具，用命令
          [
            { file: cpp, text: hp },
            made,
            { run: `mv "${win}" Source/W2.cpp` },
            { file: 'Source/W2.cpp', text: 'int a;\r\nint c;\r\n' },
            { run: `rm -f "${gone}"` },
          ],
      { cli },
    )
    allOk(did)
    // 删掉、改名的也进了待提交，提交以后库里不会还留着老文件
    assert.deepEqual(me.opened(), {
      [`Game/${cpp}`]: 'edit',
      'Game/Script/new.lua': 'add',
      [`Game/${win}`]: 'move/delete',
      'Game/Source/W2.cpp': 'move/add',
      [`Game/${gone}`]: 'delete',
    })
    assert.match(did.map((x) => x.notes.join('\n')).join('\n'), /已登记进 P4 的 changelist.*不用再自己 p4 delete/)
    const c = await card(id)
    assert.deepEqual(
      list(c.files),
      [`${cpp} +1 -1`, 'Script/new.lua +2 -0', `${gone} +0 -1`, 'Source/W2.cpp +2 -0', `${win} +0 -2`].sort(),
    )
    assert.equal(c.unkept, undefined, `都有留底 ${say(c)}`)
    assert.match(await diff(id, c, cpp), /-int Hp = 100;\n\+int Hp = 200;/)
    assert.match(await diff(id, c, gone), /^-return 1$/m)
    const r = await post(`${id}/turn-revert`, { msg: c.msg })
    assert.ok(r.ok && !r.left && !r.note, say(r))
    assert.deepEqual(r.task.changes, [], '「更改」里也没有了')
    asBefore(was)
  }
  step(
    'Claude Code、Codex：一轮里改、新建、删除、改名都在卡片上、都登记进待提交，看得到差异；撤完一字不差，待提交里什么都不剩',
  )

  // ---- 撤一个文件；命令行改的、二进制 ----
  {
    const asset = 'Content/Hero.uasset'
    const raw = bytes(asset)
    const { id, did } = await turn('有的没有留底', [
      { file: cpp, text: hp },
      { file: lua, text: 'return 5\n' },
      // 脚本自己签出、自己改：命令里看不出要动哪个文件
      { run: 'f=Source/Hero; p4 edit $f.h Source/Win.cpp && echo "// gen" >> $f.h' },
      { file: asset, base64: Buffer.from([0xc1, 0, 0, 5]).toString('base64') },
    ])
    allOk(did)
    const c = await card(id)
    // 只签出没改的（Win.cpp）不列
    assert.deepEqual(list(c.files).length, 4, say(c.files))
    assert.deepEqual(c.unkept.map((x) => `${x.path} ${x.why}`).sort(), [`${asset} binary`, 'Source/Hero.h command'])
    // 一个一个撤：有留底的撤掉、签出收回；没有留底的说明为什么，文件不动
    const one = await post(`${id}/revert`, { path: cpp })
    assert.ok(one.ok, say(one))
    assert.equal(me.opened()[`Game/${cpp}`], undefined)
    assert.ok(readOnly(cpp))
    await assert.rejects(post(`${id}/revert`, { path: asset }), /二进制/)
    // 撤整轮：能撤的撤，剩下的说清楚
    const all = await post(`${id}/turn-revert`, { msg: c.msg })
    assert.deepEqual([all.ok, all.left.sort()], [true, [asset, 'Source/Hero.h']], say(all))
    assert.equal(bytes(lua), me.depot(`Game/${lua}`))
    assert.match(bytes('Source/Hero.h'), /gen/)
    assert.notEqual(bytes(asset), raw)
  }
  clean()
  step('撤一个文件：签出跟着收回；命令行改的、二进制资源照样列出来，标明没有留底，撤的时候说明没动')

  // ---- 编码 ----
  {
    const samples = {
      'Config/gbk.ini': Buffer.from('b1ead6be3d310d0ac3fbd7d63d320d0a', 'hex'),
      'Config/bom.ini': Buffer.from('\ufeff名字=1\r\n等级=2', 'utf8'),
      'Config/u16.txt': Buffer.from('\ufeff名字=1\r\n等级=2\r\n', 'utf16le'),
    }
    me.submit(Object.fromEntries(Object.entries(samples).map(([f, b]) => [`Game/${f}`, b])), '几种编码')
    const was = Object.fromEntries(Object.keys(samples).map((f) => [f, bytes(f)]))
    const steps = Object.entries(samples).map(([file, b]) => {
      const two = file.includes('u16') ? 'utf16le' : 'latin1'
      return { file, base64: Buffer.from(b.toString(two).replace('=1', '=9'), two).toString('base64') }
    })
    const { id, did } = await turn('改几种编码', steps, { cli: 'codex' })
    allOk(did)
    const c = await card(id)
    assert.deepEqual(list(c.files), ['Config/bom.ini +1 -1', 'Config/gbk.ini +1 -1', 'Config/u16.txt +1 -1'], say(c))
    assert.match(await diff(id, c, 'Config/gbk.ini'), /-标志=1/, 'GBK 的差异读得懂')
    assert.ok((await post(`${id}/turn-revert`, { msg: c.msg })).ok)
    asBefore(was)
  }
  step('GBK、UTF-8 BOM、UTF-16、CRLF：差异读得懂，撤完一个字节都不差')

  // ---- 两个对话同时改，改到同一个文件 ----
  {
    const was = { [cpp]: bytes(cpp), [lua]: bytes(lua) }
    const x = await turn('甲改血量', [{ file: cpp, text: hp }, { run: 'sleep 1' }])
    // 乙接着在同一个文件的另一处改，同时甲又开了一轮改 Lua
    const both = await Promise.all([
      turn('乙加耐力', [{ file: cpp, text: `${hp}int Sp = 1;\n` }, { run: 'sleep 1' }], { cli: 'codex' }),
      turn('甲再改脚本', [{ file: lua, text: 'return 7\n' }, { run: 'sleep 1' }], { id: x.id }),
    ])
    const [cy, cx] = await Promise.all(both.map((b) => card(b.id)))
    assert.deepEqual([list(cy.files), list(cx.files)], [[`${cpp} +1 -0`], [`${lua} +1 -5`]])
    // 撤甲的整个对话：血量、脚本回去，乙加的还在，文件还签出着
    const r = await post(`${x.id}/conv-revert`, {})
    assert.ok(r.ok, say(r))
    assert.equal(bytes(cpp), `${was[cpp]}int Sp = 1;\n`)
    assert.equal(bytes(lua), was[lua])
    assert.deepEqual(me.opened(), { [`Game/${cpp}`]: 'edit' })
    // 用户在乙那一处又改过：和 git 项目一样说冲突，不悄悄盖掉
    writeFileSync(at(cpp), `${was[cpp]}int Sp = 99;\n`)
    const no = await post(`${both[0].id}/turn-revert`, { msg: cy.msg })
    assert.deepEqual([no.ok, no.conflicts.map((k) => k.path)], [false, [cpp]], say(no))
    assert.match(bytes(cpp), /Sp = 99/)
    writeFileSync(at(cpp), `${was[cpp]}int Sp = 1;\n`)
    assert.ok((await post(`${both[0].id}/turn-revert`, { msg: cy.msg })).ok)
    asBefore(was)
  }
  step('两个对话同时改、改到同一个文件：各记各的，撤一个不动另一个；之后又被改过的地方报冲突、不盖掉')

  // ---- 对话页开着：一轮说完进程还留着等下一句 ----
  {
    const was = { [cpp]: bytes(cpp), [lua]: bytes(lua) }
    const idle = async (id) =>
      waitFor(async () => (await call('GET', `/tasks/${id}`)).awaitingUser, { label: '停在等下一句' })
    const s = script([{ file: cpp, text: hp }])
    const { id } = await call('POST', '/tasks', {
      ...{ projectId: project.id, mode: 'chat', agentId: '', cli: 'claude', askUser: false },
      prompt: `开着页面 ${s.mark}`,
    })
    await post(`${id}/seen`, {})
    await post(`${id}/presence`, { viewerId: 'e2e-p4-keep', active: true })
    const one = await card(id)
    await idle(id)
    const next = script([{ file: lua, text: 'return 8\n' }])
    await post(`${id}/messages`, { text: `同一个进程接着改 ${next.mark}` })
    await waitFor(async () => next.did().length === 1 && (await card(id)).msg !== one.msg, { label: '第二轮记上' })
    await idle(id)
    const two = await card(id)
    assert.deepEqual([list(one.files), list(two.files)], [[`${cpp} +1 -1`], [`${lua} +1 -5`]])
    const r = await post(`${id}/revert`, { path: cpp })
    assert.ok(r.ok, say(r))
    assert.equal(bytes(cpp), was[cpp])
    assert.ok((await post(`${id}/turn-revert`, { msg: two.msg })).ok)
    asBefore(was)
    // 撤销收回了签出：还是这个进程，再改同一个文件要重新签出，不能当它还开着
    const more = script([{ file: cpp, text: hp }])
    await post(`${id}/messages`, { text: `撤完再改一次 ${more.mark}` })
    await waitFor(async () => more.did().length === 1 && (await card(id)).msg !== two.msg, { label: '第三轮记上' })
    assert.equal(more.did()[0].error, '')
    assert.deepEqual(me.opened(), { [`Game/${cpp}`]: 'edit' })
    await idle(id)
    // 不用先停就能撤回这一句：等着的进程关掉，文件一起回去
    const { messages } = await call('GET', `/tasks/${id}`)
    const back = await post(`${id}/rewind`, {
      messageId: messages.filter((m) => m.role === 'user').at(-1).id,
      files: true,
    })
    assert.ok(back.ok, say(back))
    assert.match(back.text, /撤完再改一次/)
    asBefore(was)
  }
  step(
    '对话页开着、进程留着等下一句：同一个进程的几轮各记各的，撤一个文件、撤一轮、撤回一条消息都不用先停，撤完还能接着改',
  )

  // ---- 撤回到一条消息 ----
  {
    const was = { [cpp]: bytes(cpp), 'Script/r.lua': null }
    const { id } = await turn('第一轮', [{ file: cpp, text: hp }])
    await card(id)
    const { t } = await turn(
      '第二轮',
      [
        { file: cpp, text: `${hp}// 2\n` },
        { file: 'Script/r.lua', text: 'x\n' },
      ],
      { id },
    )
    await card(id)
    const users = t.messages.filter((m) => m.role === 'user')
    const r = await post(`${id}/rewind`, { messageId: users[1].id, files: true })
    assert.ok(r.ok, say(r))
    assert.match(r.text, /第二轮/)
    assert.equal(bytes(cpp), hp)
    assert.equal(bytes('Script/r.lua'), null)
    assert.deepEqual(me.opened(), { [`Game/${cpp}`]: 'edit' }, '第一轮的签出还在')
    assert.deepEqual(list(r.task.changes), [`${cpp} +1 -1`])
    assert.ok((await post(`${id}/rewind`, { messageId: users[0].id, files: true })).ok)
    asBefore(was)
  }
  step('撤回到一条消息并还原文件：后面几轮的改动一起回去，前面的留着')

  // ---- 断线 ----
  {
    const ini = 'Config/Local.ini'
    const was = bytes(ini)
    await p4.down()
    const { id, did } = await turn('断线时改', [
      { file: ini, text: '[local]\nlevel=2\n' },
      { run: 'echo hi > Config/out.txt' },
    ])
    allOk(did)
    const c = await card(id)
    // 问不到 P4 时看得出来的照列，说明可能没列全
    assert.deepEqual([list(c.files), c.unsure], [[`${ini} +1 -1`, 'Config/out.txt +1 -0'], true], say(c))
    const r = await post(`${id}/turn-revert`, { msg: c.msg })
    assert.ok(r.ok, say(r))
    assert.match(r.note, /Connect to server failed/, 'P4 那边没跟上要说')
    assert.deepEqual([bytes(ini), bytes('Config/out.txt')], [was, null])
    await p4.up()
    assert.deepEqual(me.opened(), {})
  }
  step('服务器断线：照常留底、照常能撤，说明命令改的可能没列全、P4 那边没跟上')

  // ---- 子对话的改动记在子对话上；对话彻底删掉，留底跟着没 ----
  {
    const { id: parentTaskId } = await turn('父对话', [])
    const s = script([{ file: lua, text: 'return 100\n' }])
    const base = { projectId: project.id, mode: 'chat', agentId: '', cli: 'claude', parentTaskId }
    const kid = await call('POST', '/tasks', { ...base, prompt: `改脚本 ${s.mark}` })
    await waitTask(kid.id, (t) => t.messages.some((m) => m.turnChanges), 60000)
    const tk = await call('GET', `/tasks/${kid.id}`)
    const mine = tk.messages.flatMap((m) => m.turnChanges?.files ?? [])
    assert.deepEqual(list(mine), [`${lua} +1 -5`])
    const parent = await call('GET', `/tasks/${parentTaskId}`)
    assert.deepEqual(
      parent.messages.flatMap((m) => m.turnChanges?.files ?? []),
      [],
    )
    const keep = path.join(dataDir, 'tasks/files', kid.id, 'turn-files')
    assert.ok(existsSync(keep))
    await call('POST', `/tasks/${kid.id}/stop`, {}).catch(() => {})
    await call('DELETE', `/tasks/${kid.id}`)
    assert.ok(existsSync(keep), '回收站里的还能恢复，先留着')
    await call('DELETE', `/tasks/${kid.id}/permanent`)
    assert.ok(!existsSync(keep))
  }
  step('子对话的改动记在子对话上，不进父对话的卡片；彻底删掉对话，留底跟着删')
})
