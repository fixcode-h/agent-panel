/**
 * 面板用到 p4 的地方，在真的 p4d 上跑一遍（./fixtures/real-p4.ts）。手写的假应答写错了测试照样是绿的，这里给它们兜底。
 * 本机没有 p4d 时整份跳过并写明原因——那不是测过了。运行：npm run test:p4（没有 p4d 时加 -- --install）
 */
import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import test, { after, afterEach, before } from 'node:test'
import type { Task } from '../../shared/schema.ts'
import { cherryPickP4 } from '../cherry-pick.ts'
import { changedFiles, fileAt, fileHistory } from '../exec/vcs-history.ts'
import { trackedFiles } from '../file-index/vcs.ts'
import { p4AutoOpen, p4AutoOpenIn } from '../hooks/p4-open.ts'
import { p4ReviewDiff } from '../p4-review-diff.ts'
import { p4Runner, splitChangelists } from '../p4-split.ts'
import { createProjectSkill, deleteProjectSkill, writeProjectSkill } from '../projects/skills.ts'
import { changeStat } from './change-stat.ts'
import { noP4, startP4, startP4Sample } from './fixtures/real-p4.ts'
import replies from './fixtures/p4-replies.json' with { type: 'json' }
import { recordP4 } from './fixtures/record-p4.ts'
import { p4WorkspaceOf } from './p4-workspace.ts'
import { p4Pending } from './pending-p4.ts'
import { vcsStatus } from './status.ts'
import { moveTracked, removeTracked } from './tracked-files.ts'

const skip = noP4
let s: Awaited<ReturnType<typeof startP4Sample>>
before(async () => {
  if (noP4) return
  // 面板自己跑的 p4 从 process.env 取 PATH 和 P4CONFIG；本机自己的 P4 设置去掉，绝不能连到真的服务器上
  for (const k of Object.keys(process.env)) if (/^P4/i.test(k)) delete process.env[k]
  s = await startP4Sample()
  Object.assign(process.env, s.p4.env)
})
after(() => s?.p4.stop())
// 每条用例从「什么都没打开、都是最新」开始
afterEach(() => {
  if (!s) return
  s.p4.slow(0)
  s.p4.resume()
  for (const ws of [s.me, s.mate]) {
    ws.p4(['revert', '-w', '//...'])
    ws.p4(['sync', '-q'])
  }
})

const edit = (...files: string[]) => ({
  tool: { kind: 'edit' as const, name: 'Edit', input: {}, path: files[0], paths: files },
})
const nothing = { messages: [], changes: [] } as unknown as Task

test('录下来的应答（fixtures/p4-replies.json）和真的一字不差：假应答用的就是它们', { skip }, async () => {
  const now = await recordP4()
  assert.deepEqual(
    now,
    replies,
    'p4 换了写法，或者改了录法：看清差异对面板有没有影响，再 npm run test:p4 -- --record 重录',
  )
})

test(
  '改文件前后：只读的签出、新文件加进来，名字带 @ # % 的也一样；代码落后照样签出，落后的资源先拦一次',
  { skip },
  async () => {
    const { me, mate, project } = s
    mate.submit({ 'Game/Source/Hero.cpp': 'int Hp = 1;\n', 'Game/Content/Hero.uasset': Buffer.from([1, 0, 2]) })
    const o = p4AutoOpen(project, p4Runner(project), 'real-hook')
    const at = (f: string) => me.at(`Game/${f}`)
    const odd = 'Config/配置@2x#1%.txt'
    const said = await o.before(edit(at('Source/Hero.cpp'), at(odd), at('Script/新@3.lua')))
    assert.match(said.context ?? '', /已自动 p4 edit.*Hero\.cpp、Config\/配置@2x#1%\.txt/)
    me.write('Game/Source/Hero.cpp', 'int Hp = 2;\n')
    me.write(`Game/${odd}`, '血量=120\n')
    me.write('Game/Script/新@3.lua', 'return 3\n')
    assert.equal(await o.after(edit(at('Script/新@3.lua'))), '')
    assert.match(
      (await o.before(edit(at('Content/Hero.uasset')))).deny ?? '',
      /Hero\.uasset（本地 #1，最新 #2）.*问用户/,
    )
    assert.deepEqual(me.opened(), {
      'Game/Source/Hero.cpp': 'edit',
      [`Game/${odd}`]: 'edit',
      'Game/Script/新@3.lua': 'add',
    })
    assert.ok(!s.p4.calls().some((c) => c.includes('sync')), '面板不替用户更新')
  },
)

/**
 * 从没生效过：真的 p4 把它写在第二层（`... ... otherOpen0 mate@mate`、`... ... otherOpen 1`），parseZtag 只认一层，
 * 读出来的键是「...」。改文件前的拦截、vcs_status、待提交列表三处都拿不到。要不要修在等用户答复（2026-12-23），
 * 修好以后把 todo 去掉，并把 p4-open / p4-plan / status / pending 单测里手写的一层写法换成录下来的 fstat
 */
test('同事也打开着的资源：改之前先问，状态里标出是谁', { skip, todo: '一直没生效，等用户定了再修' }, async () => {
  const { me, mate, project } = s
  const f = 'Game/Content/Hero.uasset'
  mate.must(['edit', mate.at(f)])
  const st = await vcsStatus({ root: project, changes: [], files: ['Content/Hero.uasset'] })
  assert.deepEqual(st.rows[0]?.others, ['mate@mate'])
  assert.match(
    (await p4AutoOpen(project, p4Runner(project), 'real-others').before(edit(me.at(f)))).deny ?? '',
    /打开着/,
  )
})

test(
  '状态、待提交列表、加减行数、评审差异对得上磁盘上的改动；文件名带「 - 」的、CRLF 的、二进制的都在',
  { skip },
  async () => {
    const { me, mate, project } = s
    const copy = 'Script/main - 副本.lua'
    mate.submit({ 'Game/Content/Hero.uasset': Buffer.from([1, 0, 3]) })
    me.must(['edit', ...['Source/Win.cpp', copy, 'Content/Hero.uasset'].map((f) => me.at(`Game/${f}`))])
    me.write('Game/Source/Win.cpp', 'int a;\r\nint c;\r\n')
    me.write(`Game/${copy}`, 'local n = 2\nreturn n\n')
    me.write('Game/Content/Hero.uasset', Buffer.from([9, 0, 9]))
    me.write('Game/Source/New.cpp', 'int n;\n')
    me.must(['add', me.at('Game/Source/New.cpp')])

    const st = await vcsStatus({ root: project, changes: [] })
    const row = Object.fromEntries(st.rows.map(({ file, ...r }) => [file, r]))
    assert.deepEqual(row, {
      'Source/Win.cpp': { action: 'edit', add: 1, del: 1 },
      [copy]: { action: 'edit', add: 2, del: 1 },
      'Content/Hero.uasset': { action: 'edit', behind: true, have: 2, head: 3, binary: true },
      'Source/New.cpp': { action: 'add' },
    })
    assert.deepEqual((await changeStat(project))?.get(me.at(`Game/${copy}`)), { add: 2, del: 1 })

    const { ok } = await splitChangelists(p4Runner(project), {
      descriptions: { Lua: '副本返回二', 'C++': '补上新文件', Other: '换主角资源' },
    })
    assert.ok(ok)
    const pend = await p4Pending(project, me.root)
    assert.equal(pend.label, 'me')
    assert.deepEqual(
      pend.groups.map((g) => [g.desc, g.files.map((f) => path.basename(f.path))]),
      [
        ['[C++] 补上新文件', ['New.cpp', 'Win.cpp']],
        ['[Lua] 副本返回二', ['main - 副本.lua']],
        ['[Other] 换主角资源', ['Hero.uasset']],
      ],
    )

    const d = await p4ReviewDiff(project, ['Source/Win.cpp', copy, 'Source/New.cpp'])
    assert.match(d.diff, /^-int b;\r?$/m)
    assert.match(d.diff, /^\+local n = 2$/m)
    assert.match(d.stat, /不在差异里[\s\S]*Source\/New\.cpp$/)
    assert.doesNotMatch(d.stat.split('不在差异里')[1]!, /副本/)
  },
)

test(
  '同事先提交、用户同步过：文件不再算落后，但提交前要先 resolve——状态、待提交列表、分 changelist 都说出来；resolve 完就不提了',
  { skip },
  async () => {
    const { me, mate, project } = s
    me.submit({ 'Game/Source/Both.cpp': 'int a;\n', 'Game/Source/Mine.cpp': 'int b;\n' })
    const both = me.at('Game/Source/Both.cpp')
    me.must(['edit', both, me.at('Game/Source/Mine.cpp')])
    me.write('Game/Source/Both.cpp', 'int a;\nint c;\n')
    mate.p4(['sync', '-q'])
    mate.submit({ 'Game/Source/Both.cpp': 'int z;\nint a;\n' }, '同事先提交')
    me.must(['sync', '-q', both])

    const st = await vcsStatus({ root: project, changes: [] })
    const row = (f: string) => st.rows.find((x) => x.file === f)
    assert.deepEqual(
      ['Source/Both.cpp', 'Source/Mine.cpp'].map((f) => [row(f)?.unresolved, row(f)?.behind]),
      [
        [true, undefined],
        [undefined, undefined],
      ],
    )
    const files = async () => (await p4Pending(project, me.root)).groups.flatMap((g) => g.files)
    const unresolved = async () => (await files()).filter((f) => f.unresolved).map((f) => path.basename(f.path))
    assert.deepEqual(await unresolved(), ['Both.cpp'])

    const { ok, info } = await splitChangelists(p4Runner(project), { descriptions: { 'C++': '加体力' } })
    assert.ok(ok, info)
    assert.match(info, /还没 resolve[^\n]*Source\/Both\.cpp。/)
    assert.doesNotMatch(info, /还没 resolve[^\n]*Mine\.cpp|不是最新版本/)

    me.must(['resolve', '-ay', both])
    assert.deepEqual(await unresolved(), [])
    assert.equal((await vcsStatus({ root: project, changes: [] })).rows[0]?.unresolved, undefined)
  },
)

test('用户设了外部比较工具（P4DIFF、DIFF）时，面板问差异不去打开它', { skip }, async () => {
  const { p4, me, project } = s
  const tool = path.join(p4.base, 'compare.sh')
  writeFileSync(tool, '#!/bin/sh\necho 打开了比较窗口\n')
  chmodSync(tool, 0o755)
  me.must(['edit', me.at('Game/Source/Hero.h')])
  me.write('Game/Source/Hero.h', '#pragma once\nextern int Hp;\nextern int Mp;\n')
  try {
    for (const k of ['P4DIFF', 'DIFF', 'P4DIFFUNICODE']) process.env[k] = tool
    const d = await p4ReviewDiff(project, ['Source/Hero.h'])
    assert.match(d.diff, /^\+extern int Mp;$/m)
    assert.doesNotMatch(d.diff, /比较窗口/)
    assert.deepEqual((await changeStat(project))?.get(me.at('Game/Source/Hero.h')), { add: 1, del: 0 })
  } finally {
    for (const k of ['P4DIFF', 'DIFF', 'P4DIFFUNICODE']) delete process.env[k]
  }
})

test(
  '改名和删除：单个文件、整个文件夹、盖掉另一个文件、名字里带 @ # %；提交以后库里就是改完的样子',
  { skip },
  async () => {
    const { me } = s
    const files = ['a@1.txt', 'd/x.txt', 'd/y.txt', 'from.txt', 'to.txt', 'over.txt', 'there.txt', 'bye.txt']
    me.submit(Object.fromEntries(files.map((f) => [`mv/${f}`, `${f}\n`])))
    const at = (f: string) => me.at(`mv/${f}`)
    assert.equal(await moveTracked(at('a@1.txt'), at('b#1%.txt')), undefined)
    assert.equal(await moveTracked(at('d'), at('e')), undefined)
    assert.equal(await removeTracked(at('to.txt')), undefined)
    assert.equal(await moveTracked(at('from.txt'), at('to.txt')), undefined)
    assert.equal(await moveTracked(at('over.txt'), at('there.txt')), undefined)
    assert.equal(await removeTracked(at('bye.txt')), undefined)
    me.must(['submit', '-d', '改名'])
    assert.deepEqual(
      Object.fromEntries([...files, 'b#1%.txt', 'e/x.txt', 'e/y.txt'].map((f) => [f, me.depot(`mv/${f}`)?.trim()])),
      {
        ...Object.fromEntries(files.map((f) => [f, undefined])),
        'b#1%.txt': 'a@1.txt',
        'e/x.txt': 'd/x.txt',
        'e/y.txt': 'd/y.txt',
        'to.txt': 'from.txt',
        'there.txt': 'over.txt',
      },
    )
  },
)

test('改名换了类型：评审看得到差异；分 changelist 时一对放在新名字那一类，不拆开、不建空的', { skip }, async () => {
  const { me, project } = s
  me.submit({ 'Game/Kind/a.txt': 'a\n', 'Game/Kind/b.txt': 'b\n' })
  assert.equal(await moveTracked(me.at('Game/Kind/a.txt'), me.at('Game/Kind/a.lua')), undefined)
  me.must(['edit', me.at('Game/Kind/b.txt')])
  // 改名以后又改了：评审看得到老名字到新名字的差异，新名字不当成「不在差异里」
  me.write('Game/Kind/a.lua', 'return 1\n')
  const d = await p4ReviewDiff(project, ['Kind/a.txt', 'Kind/a.lua'])
  assert.match(d.diff, /^--- .*Kind\/a\.txt\t.*\n\+\+\+ .*Kind\/a\.lua\t.*\n[\s\S]*^\+return 1$/m)
  assert.doesNotMatch(d.stat, /不在差异里/)
  const r = await splitChangelists(p4Runner(project), { descriptions: { Lua: '配置改成脚本', Other: '改说明' } })
  assert.ok(r.ok, r.info)
  const cl = (d: string) => new RegExp(`- (\\d+)「\\[${d}\\]`).exec(r.info)![1]
  assert.deepEqual(me.opened(), {
    'Game/Kind/a.txt': `move/delete@${cl('Lua')}`,
    'Game/Kind/a.lua': `move/add@${cl('Lua')}`,
    'Game/Kind/b.txt': `edit@${cl('Other')}`,
  })
  assert.match(r.info, /\[Lua\] 配置改成脚本」：2 个文件\n.*\[Other\] 改说明」：1 个文件/)
})

test('只改大小写：服务器不分大小写时 P4 记不了，说清楚，不会标成删除', { skip }, async () => {
  const c = await startP4({ nocase: true })
  try {
    const ws = c.workspace('win')
    ws.submit({ 'Case.txt': 'x\n' })
    assert.match((await moveTracked(ws.at('Case.txt'), ws.at('case.txt'))) ?? '', /不分大小写/)
    assert.deepEqual(ws.opened(), { 'Case.txt': 'edit' })
  } finally {
    await c.stop()
  }
})

test(
  '项目技能：没签出的 SKILL.md 改得进去并签出，新建的加进来，删掉的记成删除；技能目录是软链接时记在真实位置',
  { skip },
  async () => {
    const { p4, me, project } = s
    const body = (d: string) => `---\nname: deploy\ndescription: ${d}\n---\n\n正文\n`
    const [md, sh] = ['Game/.agents/skills/deploy/SKILL.md', 'Game/.agents/skills/deploy/run.sh']
    me.submit({ [md]: body('旧的'), [sh]: 'echo 1\n' })
    // 常见的摆法：Claude Code 的技能目录链到共用的那个
    mkdirSync(me.at('Game/.claude'), { recursive: true })
    symlinkSync('../.agents/skills', me.at('Game/.claude/skills'))
    const save = (repo: string, text: string) => writeProjectSkill(project, repo, 'deploy', text, false)
    assert.deepEqual(await save('.agents/skills', body('新的')), { dir: '.agents/skills/deploy' })
    assert.equal(me.read(md).toString(), body('新的'))
    assert.deepEqual(await createProjectSkill(project, '.claude/skills', 'notes'), { dir: '.claude/skills/notes' })
    assert.deepEqual(me.opened(), { [md]: 'edit', 'Game/.agents/skills/notes/SKILL.md': 'add' })
    for (const name of ['deploy', 'notes']) assert.equal(await deleteProjectSkill(project, '.claude/skills', name), '')
    assert.deepEqual(me.opened(), { [md]: 'delete', [sh]: 'delete' })
    me.must(['revert', '//...'])

    // 只删链接、不动它指的文件夹
    rmSync(me.at('Game/.claude/skills'))
    mkdirSync(me.at('Game/.claude/skills'))
    symlinkSync('../../.agents/skills/deploy', me.at('Game/.claude/skills/deploy'))
    assert.equal(await deleteProjectSkill(project, '.claude/skills', 'deploy'), '')
    assert.deepEqual([existsSync(me.at('Game/.claude/skills/deploy')), existsSync(me.at(md))], [false, true])
    assert.deepEqual(me.opened(), {})

    // P4 连不上：没签出的照样存得进去（原子写入靠改名），原因带给用户
    await p4.down()
    const lost = await save('.agents/skills', body('断线时存的'))
    assert.match(lost.untracked ?? '', /Connect to server failed/)
    assert.equal(me.read(md).toString(), body('断线时存的'))
    assert.match(await deleteProjectSkill(project, '.agents/skills', 'deploy'), /Connect to server failed/)
    await p4.up()
  },
)

test(
  'cherry-pick：已提交的和还没提交的都搬得到另一条分支，目标没有 P4 配置文件时认出工作区并建好；撞上了留冲突标记',
  { skip },
  async () => {
    const { p4, me, project } = s
    const lua = (n: number, more = '') => `local M = {}\nfunction M.start()\n  return ${n}\nend\n${more}return M\n`
    const rel = p4.workspace('rel', { user: 'me', view: ['//depot/rel/... //rel/...'] })
    rel.submit({
      'Game/Pick/a.lua': lua(1, 'M.rel = true\n'),
      'Game/Pick/hero.uasset': Buffer.from([1, 0, 2]),
      'Game/Pick/old.txt': 'old\n',
    })
    rmSync(rel.at('.p4config'))
    me.submit({
      'Game/Pick/a.lua': lua(1),
      'Game/Pick/hero.uasset': Buffer.from([1, 0, 1]),
      'Game/Pick/old.txt': 'old\n',
    })
    const num = me.submit(
      {
        'Game/Pick/a.lua': lua(2),
        'Game/Pick/新@1.lua': 'return 1\n',
        'Game/Pick/old.txt': null,
        'Game/Pick/hero.uasset': Buffer.from([1, 0, 3]),
      },
      '开始流程返回二\n\t\n\t第二段',
    )
    const pick = (cl: string) => cherryPickP4(project, rel.at('Game'), nothing, cl, (cwd) => p4Runner(cwd))
    const r = await pick(num)
    assert.ok(r.ok, r.info)
    assert.match(
      r.info,
      /搬好 4 个文件[\s\S]*直接用这次的版本覆盖了目标：\n- Pick\/hero\.uasset[\s\S]*已经建好 .*\.p4config/,
    )
    const to = /changelist (\d+) 里搬好/.exec(r.info)![1]
    assert.deepEqual(rel.opened(), {
      'Game/Pick/a.lua': `edit@${to}`,
      'Game/Pick/hero.uasset': `edit@${to}`,
      'Game/Pick/old.txt': `delete@${to}`,
      'Game/Pick/新@1.lua': `add@${to}`,
    })
    assert.equal(rel.read('Game/Pick/a.lua').toString(), lua(2, 'M.rel = true\n'), '目标自己的那行还在')
    for (const f of ['a.lua', 'hero.uasset', '新@1.lua'])
      assert.ok(statSync(rel.at(`Game/Pick/${f}`)).mode & 0o200, `${f} 打开着，搬完还能接着改`)
    assert.match(rel.must(['describe', '-s', to]), /开始流程返回二（cherry-pick 自 \d+）/)
    rel.must(['submit', '-c', to])

    rel.submit({ 'Game/Pick/a.lua': lua(8, 'M.rel = true\n') })
    me.must(['edit', me.at('Game/Pick/a.lua')])
    me.write('Game/Pick/a.lua', lua(3))
    const split = await splitChangelists(p4Runner(project), { descriptions: { Lua: '开始流程返回三' } })
    const r2 = await pick(/- (\d+)「/.exec(split.info)![1])
    assert.ok(r2.ok, r2.info)
    assert.match(r2.info, /a\.lua（编辑，有冲突）/)
    assert.match(
      rel.read('Game/Pick/a.lua').toString(),
      /<<<<<<< target\n {2}return 8\n=======\n {2}return 3\n>>>>>>> mine/,
    )
  },
)

test(
  '认工作区：有配置文件的 p4 自己认；没有的按根目录找，服务器地址借来源目录的；不在任何工作区里的说清原因',
  { skip },
  async () => {
    const { p4, project } = s
    const run = (cwd: string) => p4Runner(cwd)
    const two = p4.workspace('two', { user: 'me' })
    const own = await p4WorkspaceOf(two.at('Game'), run)
    assert.ok(!('error' in own) && own.client === 'two' && !own.found)
    rmSync(two.at('.p4config'))
    const lost = await p4WorkspaceOf(two.at('Game'), run)
    assert.match('error' in lost ? lost.error : '', /Connect to server failed/)
    const found = await p4WorkspaceOf(two.at('Game'), run, project)
    assert.ok(!('error' in found))
    assert.deepEqual(found.found?.settings, { P4PORT: p4.port, P4USER: 'me', P4CLIENT: 'two' })
    const out = await p4WorkspaceOf(path.join(p4.base, 'home'), run, project)
    assert.match('error' in out ? out.error : '', /用户 me 名下也没有根目录包含它的工作区/)
  },
)

test('版本记录：每一版的作者、说明、内容；没有那一版、那个文件时是「没有」，不是空文件', { skip }, async () => {
  const { me, mate, project } = s
  me.submit({ 'Game/Data/表@1.txt': '一\n', 'Outside/x.txt': 'x\n' }, '加表')
  mate.p4(['sync', '-q'])
  const num = mate.submit(
    { 'Game/Data/表@1.txt': '二\n', 'Game/Data/b.txt': 'b\n', 'Outside/x.txt': 'y\n' },
    '改表\n\t\n\t第二段',
  )
  const h = await fileHistory(project, 'Data/表@1.txt')
  assert.deepEqual([h.vcs, h.base, h.error], ['p4', '#have', undefined])
  assert.deepEqual(
    h.revs.map((r) => [r.id, r.author, r.message]),
    [
      ['#2', 'mate', '改表'],
      ['#1', 'me', '加表'],
    ],
  )
  assert.deepEqual((await changedFiles(project, num)).sort(), ['Data/b.txt', 'Data/表@1.txt'])
  const text = async (rel: string, rev: string) => (await fileAt(project, rel, rev))?.toString()
  assert.equal(await text('Data/表@1.txt', '#1'), '一\n')
  assert.equal(await text('Data/表@1.txt', '#have'), '一\n')
  assert.equal(await text('Data/表@1.txt', '#2'), '二\n')
  // p4 print 对这几种都是退出码 0、stdout 空：当成空文件的话，版本对比会显示「原来是空的」
  assert.equal(await text('Data/表@1.txt', '#9'), undefined, '没有这一版')
  assert.equal(await text('Data/b.txt', '#have'), undefined, '库里有、本地没同步过')
  assert.equal(await text('Data/none.txt', '#1'), undefined, '没有这个文件')
  me.submit({ 'Game/Data/empty.txt': '' })
  assert.equal(await text('Data/empty.txt', '#1'), '', '真的是空文件')
})

test('文件索引「只收版本管理里的」：列出工作区同步下来的文件', { skip }, async () => {
  const { me, project } = s
  me.write('Game/Saved/run.log', 'x\n')
  const files = await trackedFiles(project, 'p4')
  assert.ok(files?.includes('Source/Hero.cpp'))
  assert.ok(files?.includes('Config/配置@2x#1%.txt'), '特殊文件名是原样的')
  assert.ok(files?.includes('Script/main - 副本.lua'))
  assert.ok(!files?.some((f) => f.startsWith('Saved/')))
})

test(
  '命令删掉、挪走：说清登记了哪些、没登记上的为什么；删了又写回来的改记成改动，提交以后库里和磁盘上一样',
  { skip },
  async () => {
    const { p4, me, mate, project } = s
    me.submit({
      ...Object.fromEntries(['a', 'b', 'c', 'd'].map((f) => [`Game/Gone/${f}.txt`, `${f}\n`])),
      'Game/Gone/lock.uasset': Buffer.from([1, 0]),
    })
    me.must(['edit', '-t', 'binary+l', me.at('Game/Gone/lock.uasset')])
    me.must(['submit', '-d', '只能一个人签出'])
    mate.p4(['sync', '-q'])
    mate.must(['edit', mate.at('Game/Gone/lock.uasset')])
    const o = p4AutoOpen(project, p4Runner(project), 'real-gone')
    const sh = async (command: string) => {
      const facts = {
        tool: { kind: 'shell' as const, name: 'Bash', input: { command }, path: '', paths: [], id: command },
      }
      assert.equal((await o.before(facts)).deny, undefined)
      execSync(command, { cwd: project, stdio: 'pipe', env: process.env })
      return o.after(facts)
    }
    assert.equal(
      await sh('rm -f Gone/a.txt && mv Gone/b.txt Gone/b2.txt'),
      '【面板】已登记进 P4 的 changelist（本来就打开着的留在原来那个）：删除 Gone/a.txt；改名 Gone/b.txt → Gone/b2.txt。不用再自己 p4 delete / p4 move。',
    )
    // 没进过库的、删完马上又生成的：不登记；读一下的命令一条 p4 都不多跑
    assert.equal(await sh('echo 1 > Gone/new.txt && rm Gone/new.txt && rm -f Gone/c.txt && echo c2 > Gone/c.txt'), '')
    const n = p4.calls().length
    assert.equal(await sh('cat Gone/d.txt'), '')
    assert.equal(p4.calls(n).length, 0)
    // 下一条命令又写出来的：不改的话提交时库里的照样被删
    assert.match(
      await sh('echo a2 > Gone/a.txt'),
      /标着删除还没提交，又有了新内容，已改记成对原文件的改动.*Gone\/a\.txt/,
    )
    // 别人独占着的登记不上，一起删的另一个照样登记
    assert.match(
      await sh('rm -f Gone/lock.uasset Gone/d.txt'),
      /：删除 Gone\/d\.txt。[\s\S]*没能都登记进 P4（.*exclusive file already opened.*）.*原样告诉用户/,
    )
    assert.deepEqual(me.opened(), {
      'Game/Gone/a.txt': 'edit',
      'Game/Gone/b.txt': 'move/delete',
      'Game/Gone/b2.txt': 'move/add',
      'Game/Gone/d.txt': 'delete',
    })
    me.must(['submit', '-d', '整理'])
    assert.deepEqual(
      ['a', 'b', 'b2', 'd'].map((f) => me.depot(`Game/Gone/${f}.txt`)),
      ['a2\n', undefined, 'b\n', undefined],
    )
    await p4.down()
    try {
      assert.match(await sh('rm -f Gone/b2.txt'), /没能都登记进 P4（.*Connect to server failed.*恢复以后/s)
    } finally {
      await p4.up()
    }
  },
)

test('服务器停了、收了连接不回话：改文件照常放行并说明没签出，恢复后自动签出又能用', { skip }, async () => {
  const { p4, me, project } = s
  const f = me.at('Game/Source/Hero.h')
  await p4.down()
  try {
    const o = await p4AutoOpenIn(project, 'real-down', false)
    const r = await o.before(edit(f))
    assert.equal(r.deny, undefined)
    assert.match(r.context ?? '', /P4 服务器现在连不上（.*Connect to server failed.*没签出：Source\/Hero\.h/s)
    const st = await vcsStatus({ root: project, changes: [{ path: 'Source/Hero.h', add: 1, del: 0 }] })
    assert.deepEqual(st.rows, [{ file: 'Source/Hero.h', add: 1, del: 0 }], '不能说成「不在库里」')
    assert.match(st.note ?? '', /问 P4 失败：.*Connect to server failed/)
    assert.match((await p4Pending(project, me.root)).note ?? '', /问 P4 失败：.*Connect to server failed/)
  } finally {
    await p4.up()
  }
  // 挂起整个 p4d：连得上、一直不回话
  p4.hang()
  const run = p4Runner(project, { auto: me.root })
  const t0 = Date.now()
  setTimeout(() => p4.resume(), 700)
  assert.ok((await run(['-ztag', 'info'])).ok, '缓过来就接着办，不用重来')
  assert.ok(Date.now() - t0 >= 600)
  assert.match((await (await p4AutoOpenIn(project, 'real-up', false)).before(edit(f))).context ?? '', /已自动 p4 edit/)
  assert.deepEqual(me.opened(), { 'Game/Source/Hero.h': 'edit' })
  assert.ok(existsSync(f) && readFileSync(f, 'utf8').includes('extern'))
})
