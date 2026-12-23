import { test } from 'node:test'
import assert from 'node:assert/strict'
import { p4Bucket, parseZtag, splitChangelists, type P4Run } from './p4-split.ts'
import { p4Reply } from './vcs/fixtures/p4-replies.ts'

test('按扩展名分桶：C++、表格、Lua、其他', () => {
  assert.equal(p4Bucket('//depot/Game/Source/A.cpp'), 'C++')
  assert.equal(p4Bucket('//depot/Game/Source/A.H'), 'C++')
  assert.equal(p4Bucket('D:\\Game\\Config\\Item.xlsx'), 'XLSX')
  assert.equal(p4Bucket('//depot/Data/Map.csv'), 'XLSX')
  assert.equal(p4Bucket('//depot/Script/ui/slot.lua'), 'Lua')
  assert.equal(p4Bucket('//depot/Content/M_Outline.uasset'), 'Other')
  assert.equal(p4Bucket('//depot/Script/ui/slot.luac'), 'Other')
})

test('parseZtag：多条记录按重复的 key 分开', () => {
  const recs = parseZtag('... depotFile //a/x.cpp\n... change default\n\n... depotFile //a/y.lua\n... change default\n')
  assert.deepEqual(
    recs.map((r) => r.depotFile),
    ['//a/x.cpp', '//a/y.lua'],
  )
})

test('parseZtag：描述里带空行不把一条 describe 记录拆开（已提交的 CL 要读到 status 和文件）', () => {
  // 按空行分条会把 status / depotFile 拆到第二条，cherry-pick 只看第一条，把已提交的 CL 当成 pending
  const recs = parseZtag(p4Reply('describe.submitted').out)
  assert.equal(recs.length, 1)
  assert.equal(recs[0].desc, '同事改了资源')
  assert.equal(recs[0].status, 'submitted')
  assert.equal(recs[0].depotFile0, '//depot/main/Game/Content/Hero.uasset')
})

/**
 * 假的 p4：记下每次调用，按命令返回预设的输出。stuck 是挪不动的文件：真 p4 对它们只打警告、退出码还是 0。
 * 本地路径就是 depot 路径去掉一个斜杠
 */
function fakeP4(files: string[], stuck: string[] = []) {
  const calls: { args: string[]; stdin?: string }[] = []
  let next = 100
  const descs = new Map<string, string>()
  const run: P4Run = async (args, stdin) => {
    calls.push({ args, stdin })
    const into = calls.find((c) => c.args[0] === 'reopen' && c.args[2] === args[3])
    if (args[1] === 'opened' && into) {
      const here = into.args.slice(3).filter((f) => !stuck.includes(f))
      return { ok: true, out: here.map((f) => `... depotFile ${f}\n... change ${args[3]}\n`).join('\n'), err: '' }
    }
    if (args[0] === 'reopen') {
      const bad = args.slice(3).filter((f) => stuck.includes(f))
      return { ok: true, out: '', err: bad.map((f) => `${f} - file(s) not opened on this client.`).join('\n') }
    }
    if (args[1] === 'opened') {
      // 分来源：写了文件名的只列那几个，已经挪走的不在了
      const want = args.slice(4).map((f) => f.replace(/^\/?/, '/'))
      const gone = calls.flatMap((c) => (c.args[0] === 'reopen' ? c.args.slice(3) : []))
      const here = files.filter((f) => (!want.length || want.includes(f)) && !gone.includes(f))
      return { ok: true, out: here.map((f) => `... depotFile ${f}\n... change default\n`).join('\n'), err: '' }
    }
    if (args[1] === 'where')
      return {
        ok: true,
        out: args
          .slice(2)
          .map((f) => `... depotFile ${f}\n... path ${f.slice(1)}\n`)
          .join('\n'),
        err: '',
      }
    if (args[0] === 'change' && args[1] === '-i') {
      const n = String(next++)
      descs.set(n, /Description:\n\t(.*)\n/.exec(stdin ?? '')?.[1] ?? '')
      return { ok: true, out: `Change ${n} created.`, err: '' }
    }
    if (args[1] === 'fstat')
      return {
        ok: true,
        out: files
          .map((f) => `... depotFile ${f}\n... headRev 3\n... haveRev ${f.endsWith('.lua') ? 2 : 3}\n`)
          .join('\n'),
        err: '',
      }
    if (args[1] === 'describe')
      return { ok: true, out: `... change ${args[3]}\n... desc ${descs.get(args[3])}\n`, err: '' }
    return { ok: true, out: '', err: '' }
  }
  return { run, calls }
}

test('缺某一类的描述、描述太长：不动任何文件，列出各类文件或超长的那类', async () => {
  const p4 = fakeP4(['//g/Source/Slot.cpp', '//g/Script/slot.lua'])
  const r = await splitChangelists(p4.run, { descriptions: { 'C++': '插槽描边' } })
  assert.equal(r.ok, false)
  assert.match(r.info, /缺 \[Lua\]/)
  assert.ok(!p4.calls.some((c) => c.args[0] === 'change' || c.args[0] === 'reopen'))

  // 描述太长（把原因、函数名、步骤都写进去）：同样一个文件都不动，指出哪一类超了，让它改短
  const long = fakeP4(['//g/Source/Slot.cpp', '//g/Script/slot.lua'])
  const r2 = await splitChangelists(long.run, {
    descriptions: {
      'C++': '插槽描边',
      Lua: '家装区域表保存失效修复，三个保存入口统一事务，ApplyExcelRowMutations 改用 ReadDirectExcelCellValue',
    },
  })
  assert.equal(r2.ok, false)
  assert.match(r2.info, /描述太长/)
  assert.match(r2.info, /\[Lua\]/)
  assert.doesNotMatch(r2.info, /\[C\+\+\]/, '没超的那一类不点名')
  assert.ok(!long.calls.some((c) => c.args[0] === 'change' || c.args[0] === 'reopen'))
})

test('C++ 和 Lua 各建一个 pending，标签以类型为准', async () => {
  const p4 = fakeP4(['//g/Source/Slot.cpp', '//g/Source/Slot.h', '//g/Script/slot.lua'])
  const r = await splitChangelists(p4.run, {
    descriptions: { 'C++': '[C++/Lua] 插槽描边后处理', Lua: '编辑态高亮与 GM 入口' },
  })
  assert.equal(r.ok, true, r.info)
  const made = p4.calls.filter((c) => c.args[0] === 'change' && c.args[1] === '-i').map((c) => c.stdin)
  assert.equal(made.length, 2)
  assert.match(made[0]!, /\t\[C\+\+\] 插槽描边后处理\n/)
  assert.match(made[1]!, /\t\[Lua\] 编辑态高亮与 GM 入口\n/)
  const reopen = p4.calls.filter((c) => c.args[0] === 'reopen').map((c) => c.args)
  assert.deepEqual(reopen, [
    ['reopen', '-c', '100', '//g/Source/Slot.cpp', '//g/Source/Slot.h'],
    ['reopen', '-c', '101', '//g/Script/slot.lua'],
  ])
  assert.ok(!p4.calls.some((c) => c.args.includes('submit')))
  // 落后的文件要列出来交给用户，最新的不提
  assert.match(r.info, /不是最新版本.*slot\.lua（本地 #2，最新 #3）/)
  assert.doesNotMatch(r.info, /Slot\.cpp（本地/)
})

test('拆一个混在一起的 pending：挪空后删掉原来的；只有一类时不动', async () => {
  const p4 = fakeP4(['//g/Source/Slot.cpp', '//g/Script/slot.lua'])
  const r = await splitChangelists(p4.run, { from: '1213390', descriptions: { 'C++': '描边', Lua: '高亮' } })
  assert.equal(r.ok, true, r.info)
  assert.ok(p4.calls.some((c) => c.args.join(' ') === 'change -d 1213390'))

  const one = fakeP4(['//g/Script/slot.lua'])
  const r2 = await splitChangelists(one.run, { from: '1213390', descriptions: { Lua: '高亮' } })
  assert.equal(r2.ok, true)
  assert.match(r2.info, /不用拆。\n注意：这些文件不是最新版本/, '不用拆也说现在交不交得了')
  assert.ok(!one.calls.some((c) => c.args[0] === 'change'))
})

test('没写 files：只分这个对话自己的，剩下的按是谁的列出来；写了 files 照写的分', async () => {
  const [mine, both, theirs, hand] = ['//g/a.cpp', '//g/both.cpp', '//g/theirs.cpp', '//g/hand.lua']
  const owner = async () => ({
    mine: (abs: string) => ['/g/a.cpp', '/g/both.cpp'].includes(abs),
    other: (abs: string) => (/both|theirs/.test(abs) ? '改界面' : undefined),
    shared: (abs: string) => (/both/.test(abs) ? '改界面' : undefined),
  })
  const moved = (p4: ReturnType<typeof fakeP4>) =>
    p4.calls.filter((c) => c.args[0] === 'reopen').flatMap((c) => c.args.slice(3))
  const p4 = fakeP4([mine, both, theirs, hand])
  const r = await splitChangelists(p4.run, { descriptions: { 'C++': '描边' } }, { owner })
  assert.equal(r.ok, true, `别人的 Lua 不用写描述 ${r.info}`)
  assert.deepEqual(moved(p4), [mine, both])
  assert.match(r.info, /别的对话也改过，一起分进来了：\/\/g\/both\.cpp（「改界面」）/)
  assert.match(
    r.info,
    /default 里还有 2 个不是这个对话改的，没动：\n- 对话「改界面」改过：\/\/g\/theirs\.cpp\n- 不清楚是谁/,
  )

  // 一个自己的都没有：什么都不动
  const none = fakeP4([theirs, hand])
  const n = await splitChangelists(none.run, { descriptions: { 'C++': 'x', Lua: 'y' } }, { owner })
  assert.equal(n.ok, false)
  assert.match(n.info, /打开着的 2 个文件都不是这个对话改的，没动/)
  assert.deepEqual(
    none.calls.filter((c) => c.args[0] === 'change' || c.args[0] === 'reopen'),
    [],
  )

  // 用户要拆的编号里全是他自己打开的：点名了就分，挪空了照样删掉原来的
  const named = fakeP4([theirs, hand])
  const input = { from: '7', files: [theirs, hand], descriptions: { 'C++': 'x', Lua: 'y' } }
  assert.equal((await splitChangelists(named.run, input, { owner })).ok, true)
  assert.deepEqual(moved(named), [theirs, hand])
  assert.ok(named.calls.some((c) => c.args.join(' ') === 'change -d 7'))
  // 还有别人的留在里面：不删
  const some = fakeP4([mine, theirs])
  const s = await splitChangelists(some.run, { from: '7', descriptions: { 'C++': 'x' } }, { owner })
  assert.deepEqual([s.ok, moved(some)], [true, [mine]], '里面混着别的对话的，只有一类也要拆开')
  assert.ok(!some.calls.some((c) => c.args.join(' ') === 'change -d 7'))
})

test('项目外文档根里的文件不分、不挪，原样留着并告诉 Agent', async () => {
  const p4 = fakeP4(['//g/Client/Source/Slot.cpp', '//g/docs/modules/ui/README.md'])
  const where = p4.run
  const run: P4Run = async (args, stdin) => {
    if (args[1] === 'where') {
      await where(args, stdin)
      return {
        ok: true,
        out: '... depotFile //g/Client/Source/Slot.cpp\n... path D:\\G\\Client\\Source\\Slot.cpp\n\n... depotFile //g/docs/modules/ui/README.md\n... path D:\\G\\docs\\modules\\ui\\README.md\n',
        err: '',
      }
    }
    return where(args, stdin)
  }
  const r = await splitChangelists(run, { descriptions: { 'C++': '插槽描边' } }, { skipUnder: 'D:\\G\\docs' })
  assert.equal(r.ok, true, r.info)
  const moved = p4.calls.filter((c) => c.args[0] === 'reopen').flatMap((c) => c.args)
  assert.ok(moved.includes('//g/Client/Source/Slot.cpp'))
  assert.ok(!moved.includes('//g/docs/modules/ui/README.md'))
  assert.match(r.info, /项目外文档根 D:\\G\\docs 里的 1 个文件没分/)
  // 只有项目外的文档：不建 changelist
  const only = fakeP4(['//g/docs/a.md'])
  const run2: P4Run = async (args, stdin) =>
    args[1] === 'where'
      ? { ok: true, out: '... depotFile //g/docs/a.md\n... path /g/docs/a.md\n', err: '' }
      : only.run(args, stdin)
  const r2 = await splitChangelists(run2, { descriptions: {} }, { skipUnder: '/g/docs' })
  assert.equal(r2.ok, false)
  assert.ok(!only.calls.some((c) => c.args[0] === 'change'))
})

test('p4 说成功但文件没挪过去：不报分好，点名是哪几个；一个都没进去就删掉刚建的空 changelist', async () => {
  // p4 reopen 对没打开的文件只打一行警告，退出码是 0：以前会照报「C++：2 个文件」
  const some = fakeP4(['//g/Source/Slot.cpp', '//g/Source/Slot.h'], ['//g/Source/Slot.h'])
  const r = await splitChangelists(some.run, { descriptions: { 'C++': '插槽描边' } })
  assert.equal(r.ok, false)
  assert.match(r.info, /有 1 个文件没挪进 100.*not opened on this client.*Slot\.h/)
  assert.ok(!some.calls.some((c) => c.args[0] === 'change' && c.args[1] === '-d'), '里面有文件的 changelist 不删')

  const none = fakeP4(['//g/Source/Slot.cpp', '//g/Script/slot.lua'], ['//g/Script/slot.lua'])
  const r2 = await splitChangelists(none.run, { descriptions: { 'C++': '插槽描边', Lua: '高亮入口' } })
  assert.equal(r2.ok, false)
  assert.match(r2.info, /- 100「\[C\+\+\] 插槽描边」：1 个文件/, '已经分好的那一类照样列出来')
  assert.match(r2.info, /空的 101 已经删掉/)
  assert.deepEqual(none.calls.find((c) => c.args[1] === '-d')?.args, ['change', '-d', '101'])
})

test('P4 连不上、超时：照实说问不到、一个都没分，不说成没有打开的文件；真没有打开的才让它先签出', async () => {
  for (const err of [p4Reply('down').err, 'p4 opened：超时没有结束']) {
    const r = await splitChangelists(async () => ({ ok: false, out: '', err }), { descriptions: { 'C++': '改血量' } })
    assert.equal(r.ok, false)
    assert.match(r.info, /问不到 P4.*(Connect to server failed|超时没有结束).*不是没改过.*恢复/)
    assert.doesNotMatch(r.info, /没有打开的文件|p4 edit/)
  }
  // 编号不存在、没登录：等恢复没有用，照 p4 的原话说
  const gone = async () => ({ ok: false, out: '', err: 'Change 99999 unknown.' })
  const bad = await splitChangelists(gone, { from: '99999', descriptions: {} })
  assert.match(bad.info, /p4 报错.*Change 99999 unknown/)
  assert.doesNotMatch(bad.info, /恢复|没有打开的文件/)
  // 列出来以后才断的：认不出是谁改的，不能说成「都不是这个对话改的」
  const half: P4Run = async (args) =>
    args[1] === 'opened'
      ? { ok: true, out: '... depotFile //depot/A.cpp\n... action edit', err: '' }
      : { ok: false, out: '', err: p4Reply('down').err }
  const owner = async () => ({ mine: () => true, other: () => undefined, shared: () => undefined })
  const cut = await splitChangelists(half, { descriptions: { 'C++': '改血量' } }, { owner })
  assert.match(cut.info, /问不到 P4.*一个都没分/)
  const none = { ok: true, out: '', err: 'Source/A.cpp - file(s) not opened in default changelist.' }
  const r = await splitChangelists(async () => none, { descriptions: {} })
  assert.match(r.info, /里没有打开的文件.*先用 p4 edit/)
})
