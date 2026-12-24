/**
 * 某次评审之后又改了什么（./since.ts），在真的 P4 工作区里：签出着的源码被命令改了要算，没进库的产物不算，提交、同步过的不算。
 * 本机没有 p4d 时跳过并写明原因，运行见 server/vcs/fixtures/real-p4.ts
 */
import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, afterEach, before } from 'node:test'
import type { HookFacts } from '../../../shared/hooks/index.ts'
import type { TaskMessage } from '../../../shared/schema.ts'

process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'ap-since-p4-'))
// 它会带进服务端模块，数据目录在加载时就定了：静态 import 的话测试数据会写进本机真的那份
const { noP4, startP4Sample } = await import('../../vcs/fixtures/real-p4.ts')
const { p4AutoOpen } = await import('../../hooks/p4-open.ts')
const { turnFilesHook } = await import('../../hooks/turn-files.ts')
const { p4Runner } = await import('../../p4-split.ts')
const { keptDiffOf, keptEdits, keptLeft, keptSince, markReview } = await import('./since.ts')
const { beginKeptTurn, endKeptTurn } = await import('./turn.ts')

const skip = noP4
let s: Awaited<ReturnType<typeof startP4Sample>>
before(async () => {
  if (noP4) return
  for (const k of Object.keys(process.env)) if (/^P4/i.test(k)) delete process.env[k]
  s = await startP4Sample()
  Object.assign(process.env, s.p4.env)
})
after(() => s?.p4.stop())
afterEach(async () => {
  if (!s) return
  s.me.p4(['revert', '-w', '//...'])
  s.me.p4(['sync', '-q'])
  s.me.p4(['clean', '//...'])
})

const at = (f: string) => path.join(s.project, f)
const HERO = 'Source/Hero.cpp'
let calls = 0
function conv(id: string) {
  const p4 = p4AutoOpen(s.project, p4Runner(s.project), id)
  const hook = turnFilesHook({ taskId: id, cwd: s.project, p4, commands: true })
  const task: Parameters<typeof keptSince>[0] = { id, messages: [], changes: [] }
  const say = (over: Record<string, unknown>) => {
    const m = { id: `m${++calls}`, role: 'agent', text: '', at: new Date().toISOString(), tools: [], ...over }
    task.messages.push(m as unknown as TaskMessage)
  }
  const run = async (tool: object, work: () => void) => {
    const facts = { tool: { ...tool, id: `c${++calls}` } } as HookFacts
    await p4.before(facts)
    await hook.before(facts)
    work()
    await p4.after(facts)
    await hook.after(facts)
  }
  const c = {
    task,
    edit: async (f: string, change: (old: string) => string) => {
      say({ tools: [{ name: 'Edit', kind: 'edit', label: f }] })
      await run({ kind: 'edit', name: 'Edit', input: {}, path: f, paths: [f] }, () => {
        let old = ''
        try {
          old = readFileSync(at(f), 'latin1')
        } catch {
          // 新文件
        }
        writeFileSync(at(f), change(old), 'latin1')
      })
    },
    sh: (command: string) =>
      run({ kind: 'shell', name: 'Bash', input: { command }, path: '', paths: [] }, () => {
        execSync(command, { cwd: s.project, stdio: 'pipe' })
      }),
    turn: async (work: () => Promise<void>) => {
      await beginKeptTurn(id, s.project, false)
      await work()
      await endKeptTurn(id, (turnChanges) => say({ turnChanges }))
    },
    mark: async () => (await markReview(task, s.project))!,
    since: async (mark: string) => {
      const r = await keptSince(task, s.project, mark)
      return 'lost' in r ? r.lost : r.files.map((f) => `${f.path} ${f.whole ?? `+${f.add} -${f.del}`}`).sort()
    },
  }
  return c
}

test('评审之后脚本改了签出着的源码要算；没进库的日志、编译产物不算，加进 P4 就算', { skip }, async () => {
  const c = conv('p1')
  s.me.must(['edit', at('Source/Hero.h')])
  await c.turn(() => c.edit(HERO, (x) => x.replace('100', '150')))
  const { mark, files } = await c.mark()
  assert.deepEqual(files, [HERO])
  await c.turn(async () => {
    await c.sh('printf "ok\\n" > run.log')
    await c.sh('printf "ok\\n" > gen.lua')
  })
  assert.deepEqual(await c.since(mark), [], '跑一次测试留下的日志不用再评')
  await c.turn(async () => {
    // 命令里看不出动哪个文件：靠 P4 里签出着、内容又变了认出来
    await c.sh(`for f in Hero; do for e in h cpp; do printf '// 脚本加的\\n' >> Source/$f.$e; done; done`)
    await c.sh('p4 add gen.lua && rm run.log')
  })
  assert.deepEqual(await c.since(mark), ['Source/Hero.cpp +1 -0', 'Source/Hero.h command', 'gen.lua +1 -0'])
  const r = (await keptSince(c.task, s.project, mark)) as { files: Parameters<typeof keptDiffOf>[1] }
  const diff = await keptDiffOf('p1', r.files, 1)
  assert.match(diff, /^\+\/\/ 脚本加的$/m)
  assert.doesNotMatch(diff, /^[+-].*150/m, '评审看过的那一处不再给')
})

test('用户把评审过的提交了、又同步下来同事的改动：和库里一样，不算又改了', { skip }, async () => {
  const c = conv('p2')
  await c.turn(() => c.edit(HERO, (x) => x.replace('100', '150')))
  const { mark } = await c.mark()
  s.me.must(['submit', '-d', '用户提交'])
  s.mate.must(['sync', '-q'])
  s.mate.submit({ 'Game/Source/Hero.cpp': '#include "Hero.h"\n\nint Hp = 999;\n' }, '同事改的')
  s.me.must(['sync', '-q'])
  assert.match(readFileSync(at(HERO), 'latin1'), /999/)
  assert.deepEqual(await c.since(mark), [])
  await c.turn(() => c.edit(HERO, (x) => x.replace('999', '1000')))
  assert.deepEqual(await c.since(mark), [`${HERO} +1 -2`], '提交以后自己又改的照样算')
})

test('这一轮中途 P4 忽然连不上：报错请它稍后再试，不当成没改；一直连不上的本机按看得到的算', { skip }, async () => {
  const c = conv('p3')
  await c.turn(() => c.edit(HERO, (x) => x.replace('100', '150')))
  const { mark } = await c.mark()
  await beginKeptTurn('p3', s.project, false)
  await c.sh('printf "1\\n" > a.log')
  assert.deepEqual(await c.since(mark), [])
  await s.p4.down()
  await assert.rejects(c.since(mark), /问不到 P4/)
  await endKeptTurn('p3', () => {})
  await s.p4.up()
  assert.match(String(await c.since(mark)), /漏记了一段命令/)
  const again = (await c.mark()).mark
  await s.p4.down()
  await c.turn(() => c.sh('printf "3\\n" > c.log'))
  const blind = await c.since(again)
  await s.p4.up()
  assert.deepEqual(blind, ['c.log +1 -0'])
})

test('评审过的改动又被还原掉了：要再看，评审看过的那段代码没有了；断线时只用命令改的照样认得出', { skip }, async () => {
  const c = conv('p4')
  await c.turn(() => c.edit(HERO, (x) => `${x}// 评审过的\n`))
  // P4 的提交时间只精确到秒：等过这一秒，样例里那一版才算得上比评审早
  await new Promise((r) => setTimeout(r, 1100))
  const { mark } = await c.mark()
  await c.turn(() => c.sh(`p4 revert ${HERO}`))
  assert.deepEqual(await c.since(mark), [`${HERO} +0 -1`])

  const d = conv('p5')
  await beginKeptTurn('p5', s.project, false)
  await d.sh(`chmod u+w Source/Hero.h && sed -i 's/Hp/Mp/' Source/Hero.h`)
  await s.p4.down()
  const files = await keptEdits(d.task, s.project).finally(() => s.p4.up())
  assert.deepEqual(
    files?.map((f) => f.path),
    ['Source/Hero.h'],
    '以前问不到 P4 就当成没改过文件，收尾不要求评审',
  )
})

test(
  '没有留底的（脚本改的）又自己 p4 revert 掉了：和库里一样，不再拿去审；提交了的、还在的照旧',
  { skip },
  async () => {
    // P4 的提交时间只精确到秒：样例里那一版要比对话开始早
    await new Promise((r) => setTimeout(r, 1100))
    const c = conv('p6')
    await c.turn(() =>
      c.sh(`d=Source; p4 edit $d/Hero.h $d/Hero.cpp && echo '// 脚本' | tee -a $d/Hero.h >> $d/Hero.cpp`),
    )
    const left = async () => (await keptLeft(c.task, s.project)).left.sort()
    assert.deepEqual(await left(), [HERO, 'Source/Hero.h'])
    s.me.must(['revert', at('Source/Hero.h')])
    assert.deepEqual(await left(), [HERO])
    s.me.must(['submit', '-d', '用户提交'])
    assert.deepEqual(await left(), [HERO])
  },
)
