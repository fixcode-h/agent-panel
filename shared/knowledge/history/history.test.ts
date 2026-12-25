/** 「从以前的对话里找」的纯逻辑：材料怎么整理、模型的回答怎么核对、怎么合并、这次看哪些。运行：npm run test:unit */
import assert from 'node:assert/strict'
import test from 'node:test'
import { awayNote } from '../../away.ts'
import { diagnosisFixPrompt } from '../../diagnosis.ts'
import { inLang } from '../../i18n.ts'
import type { TaskMessage } from '../../schema.ts'
import { missesPrompt, panelPrompt } from '../distill.ts'
import { findPrompt, knownCommands, knownPaths, parseFound } from './find.ts'
import { FIND_HEAD } from './heads.ts'
import { historyMaterial, type HistoryTask } from './material.ts'
import { historyCause, lessonOf } from './lesson.ts'
import { pickTalks, scanTokens, type HistoryTalk } from './pick.ts'
import { saidIn, sameWords } from './said.ts'
import { applySort, oldFor, SORT_OLD, sortPrompt } from './sort.ts'
import { editProblems, type HistoryConv, type HistoryItem } from './types.ts'
import { writtenIndex, writtenOf } from './written.ts'

const at = (n: number) => new Date(Date.UTC(2026, 10, 1, 8, n)).toISOString()
let n = 0
const user = (min: number, text: string, more: Partial<TaskMessage> = {}) =>
  ({ id: `u${++n}`, role: 'user', at: at(min), text, tools: [], ...more }) as unknown as TaskMessage
const agent = (min: number, text: string, tools: [string, string, boolean?][] = []) =>
  ({
    id: `a${++n}`,
    role: 'agent',
    at: at(min),
    text,
    tools: tools.map(([kind, label, failed]) => ({ kind, label, ...(failed && { failed }) })),
  }) as unknown as TaskMessage
const talk = (messages: TaskMessage[], id = 'T1'): HistoryTask => ({ id, title: id, messages, roots: ['/proj'] })

test('材料：用户的话带编号，两句之间写 Agent 改了什么、面板推了什么', () => {
  const m = historyMaterial([
    talk([
      user(0, '把存盘改一下'),
      agent(1, '改好了，还顺手重构了一下', [
        ['edit', '/proj/src/save.ts'],
        ['run', 'npm test', true],
        ['read', '/etc/hosts'],
      ]),
      user(2, '不要顺手重构，只改我说的'),
      agent(3, '撤回了', [['edit', '/proj/src/load.ts']]),
      user(4, '检查又让你重测', { panel: 'wrapup' } as Partial<TaskMessage>),
    ]),
  ])
  assert.equal(m.parts.length, 1)
  assert.deepEqual(
    m.parts[0].words.map((w) => [w.key, w.text]),
    [
      ['w1', '把存盘改一下'],
      ['w2', '不要顺手重构，只改我说的'],
    ],
  )
  const text = m.parts[0].text
  assert.match(text, /\[w2\] 2026-11-01 用户说：不要顺手重构/)
  assert.match(text, /（Agent 改了 src\/save\.ts；命令失败 npm test；回复结尾「改好了，还顺手重构了一下」）/)
  // 面板推的不算用户说的话
  assert.match(text, /面板推来 收尾检查：检查又让你重测/)
  // 项目外的文件不算；说完以后 Agent 改的才是这句话在说的文件
  assert.deepEqual([...m.files], ['src/save.ts', 'src/load.ts'])
  assert.deepEqual(m.parts[0].words[1].near, ['src/load.ts'])
})

test('材料：看过的只看新说的，前面两句留着当上下文、不编号；说得多的分段', () => {
  const msgs = [user(0, '第一句'), user(1, '第二句'), user(2, '第三句'), agent(3, '好'), user(4, '还是不对')]
  const m = historyMaterial([talk(msgs)], at(2))
  assert.deepEqual(
    m.parts[0].words.map((w) => [w.key, w.text]),
    [['w1', '还是不对']],
  )
  assert.ok(!m.parts[0].text.includes('第一句'))
  assert.match(m.parts[0].text, /\[前面说过的\] 2026-11-01 用户说：第二句/)

  const long = historyMaterial([talk(Array.from({ length: 95 }, (_, i) => user(i, `第 ${i} 句要求`)))])
  assert.deepEqual(
    long.parts.map((p) => p.words.length),
    [40, 40, 15],
  )
  assert.equal(long.parts[2].words[0].key, 'w81')
  assert.equal(historyMaterial([talk([agent(0, '没人说话')])]).parts.length, 0)
})

test('材料：父子对话里的同一句话只算一次，贴了日志的一句留头尾', () => {
  const said = user(0, '表头别固定')
  const child = {
    ...user(1, '派单'),
    peer: { from: 'T1', said: [{ id: said.id, at: said.at, text: said.text }] },
  } as unknown as TaskMessage
  const log = `报错了\n${'x'.repeat(5000)}\n别再吞掉错误`
  const m = historyMaterial([talk([said, user(2, log)]), talk([child], 'T2')])
  assert.equal(m.parts[0].words.filter((w) => w.text === '表头别固定').length, 1)
  assert.match(m.parts[0].text, /报错了/)
  assert.match(m.parts[0].text, /别再吞掉错误/)
  assert.ok(m.parts[0].text.length < 1500)
})

test('材料：面板替用户写的、「我不在」时面板替他选的不算他说的；分叉抄来的在原来那边看', () => {
  const fix = { rootCause: { title: '少判空', detail: '' }, fixes: [], files: [] }
  const byPanel = [
    diagnosisFixPrompt(fix as never),
    panelPrompt('项目', [], [], {} as never),
    missesPrompt('项目', []),
    '【修复】第 2 项',
    '你上面的 JSON 不符合要求：少了 items',
  ]
  const answers = [{ question: '放哪边', answer: '右边' }]
  const away = (lang: 'zh' | 'en') => inLang(lang, () => awayNote(['右边']))
  const said = (msgs: TaskMessage[], analysis?: unknown) =>
    saidIn({ messages: msgs, analysis: analysis as never }).map((s) => s.text)
  assert.deepEqual(said([...byPanel.map((x, i) => user(i, x)), user(9, '按钮放右边')]), ['按钮放右边'])
  const system = (text: string) => user(1, text, { role: 'system', answers } as Partial<TaskMessage>)
  assert.deepEqual(said([system(away('zh')), system(away('en'))]), [])
  assert.deepEqual(said([system('回答了提问')]), ['右边'])
  assert.deepEqual(said([user(0, '请分析这个 Bug'), user(1, '不是这个原因')], { kind: 'bug' }), ['不是这个原因'])

  // 一张提问卡上几个回答时间一样、字数也一样，都要给模型看
  const card = user(2, '回答了提问', {
    role: 'system',
    answers: [...answers, { question: '默认展开吗', answer: '折叠' }],
  } as Partial<TaskMessage>)
  const copy = user(0, '表头别固定')
  const texts = (msgs: TaskMessage[], copied?: ReadonlySet<string>) =>
    historyMaterial([talk(msgs)], '', copied).parts[0].words.map((w) => w.text)
  assert.deepEqual(texts([copy, card]), ['表头别固定', '右边', '折叠'])
  // 抄来的回答也归原来那边；分叉以后新答的照样算
  const later = { ...card, id: 'later', at: at(6), answers }
  assert.deepEqual(texts([copy, card, user(5, '列宽用百分比'), later], new Set([sameWords(copy)])), [
    '列宽用百分比',
    '右边',
  ])
})

const material = historyMaterial([
  talk([
    user(0, '参数别换行，说过几次了'),
    agent(1, '好', [
      ['edit', '/proj/Source/A.cpp'],
      ['run', 'npm run test:e2e -- --failed'],
    ]),
    user(2, '这个按钮放右边'),
    agent(3, '好', [['edit', '/proj/web/Bar.tsx']]),
    user(4, '这个版本先不发'),
  ]),
])
const words = material.parts[0].words
const reply = (items: unknown[]) => '```json\n' + JSON.stringify({ items }) + '\n```'
const found = (items: unknown[]) => parseFound(reply(items), { title: '对话', words, material })

test('核对回答：原话按编号取，没碰过的文件、没跑过的命令去掉', () => {
  const [r] = found([
    {
      kind: 'rule',
      words: ['w1', '[w9]'],
      quote: '参数别换行',
      title: '函数 `参数` 写在一行',
      rule: '',
      paths: ['Source/', 'Plugins/别处/'],
      commands: ['npm run test:e2e', 'rm -rf dist'],
    },
  ]).items
  assert.equal(r.title, '函数 参数 写在一行')
  assert.deepEqual(r.paths, ['Source'])
  assert.deepEqual(r.commands, ['npm run test:e2e'])
  assert.deepEqual(
    r.quotes.map((q) => [q.task, q.text, q.title]),
    [['T1', '参数别换行', '对话']],
  )
  // 抄错了字的用整句原话，不用模型编的
  assert.equal(
    found([{ kind: 'rule', words: ['w1'], quote: '参数不许换行', title: 'x' }]).items[0].quotes[0].text,
    words[0].text,
  )
})

test('核对回答：没有原话的、类别不认识的丢掉；只管一处又找不到文件的不记', () => {
  const bad = { kind: 'rule', words: ['w8'], title: '编的' }
  // 一条都对不上是编号写错了，要当成没看成；有对得上的就只丢这一条
  assert.match(found([bad]).error!, /编号都对不上/)
  assert.equal(found([bad, { kind: 'rule', words: 'W1，w3', title: '编号的别种写法' }]).items[0].quotes.length, 2)
  assert.deepEqual(found([{ kind: 'known', words: ['w1'], title: 'x' }]).items, [])
  // 没写文件的用说完那句 Agent 改的
  const [right, once] = found([
    { kind: 'place', words: ['w2'], title: '按钮放右边', paths: ['web/Nope.tsx'] },
    { kind: 'place', words: ['w3'], title: '先不发' },
  ]).items
  assert.deepEqual([right.kind, right.paths], ['place', ['web/Bar.tsx']])
  // 最后一句后面没有改动，往前找到的也算；真的一个文件都没有的才降级
  assert.equal(once.kind, 'place')
  const none = historyMaterial([talk([user(0, '标题别加粗')])])
  assert.equal(
    parseFound(reply([{ kind: 'place', words: ['w1'], title: 'x' }]), {
      title: '',
      words: none.parts[0].words,
      material: none,
    }).items[0].kind,
    'once',
  )
  assert.match(parseFound('我看完了', { title: '', words, material }).error!, /JSON/)
  assert.match(parseFound('```json\n{"a":1}\n```', { title: '', words, material }).error!, /items/)
})

test('核对回答：规矩写了范围却一个都没核对上，标出来，不当成「哪儿都适用」', () => {
  const [lost, some, wide] = found([
    { kind: 'rule', words: ['w1'], title: 'a', paths: ['Plugins/别处/'], commands: ['rm -rf dist'] },
    { kind: 'rule', words: ['w1'], title: 'b', paths: ['Plugins/别处/', 'Source/A.cpp'] },
    { kind: 'rule', words: ['w1'], title: 'c' },
  ]).items
  assert.deepEqual([lost.paths, lost.lost], [[], ['Plugins/别处/', 'rm -rf dist']])
  assert.deepEqual([some.paths, some.lost], [['Source/A.cpp'], undefined])
  assert.equal(wide.lost, undefined)
})

test('文件和命令的核对', () => {
  const files = new Set(['web/src/a.ts', 'docs/x.md'])
  assert.deepEqual(knownPaths(['web/', 'server/', '**', 'docs/*.md', 'web/'], files), ['web', 'docs/*.md'])
  assert.deepEqual(knownCommands(['p4 edit', 'git push'], ['git commit -m x'], '记得先 p4 edit 再改'), ['p4 edit'])
  // 材料里省略过的路径对回原来的；用户自己说过、命令里出现过的也算
  const deep = new Set(['Source/Game/Private/UI/Bag/BagPanel.cpp'])
  assert.deepEqual(knownPaths(['Source/Game/…/BagPanel.cpp', 'Source/Game/…'], deep), [...deep, 'Source/Game'])
  assert.deepEqual(knownPaths(['Content/DataTables/'], new Set(), '掉落表在 Content/DataTables 下面'), [
    'Content/DataTables',
  ])
  assert.deepEqual(knownCommands(['npm run test:e2e -- --fai…'], ['cd x && npm run test:e2e -- --failed'], ''), [
    'npm run test:e2e --',
  ])
  assert.ok(findPrompt({ title: 'x', text: 'y', part: 1, parts: 1 }).startsWith(FIND_HEAD))
})

test('写着的规矩：按条拆开，挑最像的几段', () => {
  const md =
    '# 代码风格\n\n- 函数声明的参数写在一行，不要逐个换行\n- 短\n\n```\n- 代码块里的不算\n```\n\n一段话\n接着写。'
  const list = writtenOf('AGENTS.md', md)
  assert.deepEqual(
    list.map((w) => w.text),
    ['代码风格：函数声明的参数写在一行，不要逐个换行', '代码风格：一段话 接着写。'],
  )
  assert.ok(!list.some((w) => w.text.includes('代码块')))
  const like = writtenIndex(list)
  assert.equal(like('函数参数写在一行不要换行')[0]?.text, list[0].text)
  assert.deepEqual(like('存盘失败要提示用户'), [])
  // 加粗、反引号去掉；一大段按句切开，每块都带小标题
  assert.equal(writtenOf('x', '- **别加** `const` 前缀，要用就写全')[0].text, '别加 const 前缀，要用就写全')
  const parts = writtenOf('x', `## 存盘\n\n${'失败了要告诉用户是哪个文件没写成。'.repeat(60)}`)
  assert.ok(parts.length > 1 && parts.every((w) => w.text.startsWith('存盘：') && w.text.length <= 400))
})

const item = (id: string, min: number, more: Partial<HistoryItem> = {}): HistoryItem => ({
  id,
  kind: 'rule',
  title: id,
  rule: '',
  quotes: [{ task: 'T1', title: '', msg: `m-${id}`, at: at(min), text: `原话 ${id}` }],
  paths: [],
  commands: [],
  expKind: 'locate',
  keywords: [],
  who: '',
  state: 'new',
  sorted: false,
  ...more,
})
const none = new Map()

test('整理：同一件事合成一条，以前找到的在就以它为准，原话都留着', () => {
  const a = item('a', 1, { paths: ['x.ts'] })
  const b = item('b', 5, { paths: ['y.ts'] })
  const old = item('old', 0, { sorted: true, state: 'recorded', as: { kind: 'lesson', id: 'L1' }, paths: ['z.ts'] })
  const r = applySort(
    reply([
      { id: 'N2', same: 'N1' },
      { id: 'N1', same: 'E1' },
    ]),
    { fresh: [a, b], old: [old], written: none },
  )
  assert.equal(r.items.length, 1)
  assert.equal(r.items[0].id, 'old')
  assert.equal(r.items[0].state, 'recorded')
  assert.deepEqual(
    r.items[0].quotes.map((q) => q.text),
    ['原话 old', '原话 a', '原话 b'],
  )
  assert.deepEqual(r.items[0].paths, ['z.ts', 'x.ts', 'y.ts'])
  // 都是新的留最后说的那条；有一条哪儿都适用，合起来就不限文件
  const two = applySort(reply([{ id: 'N1', same: 'N2' }]), { fresh: [item('a', 1), b], old: [], written: none })
  assert.deepEqual([two.items[0].id, two.items[0].paths], ['b', []])
})

test('整理：说反了的旧的标上，写着的归到「不用再记」，写反了的标出来', () => {
  const w = { label: 'AGENTS.md', text: '函数参数写在一行' }
  const w2 = { label: 'x 技能', text: '改完先问用户' }
  const fresh = [item('ask', 1), item('dont', 9), item('style', 3)]
  const input = {
    fresh,
    old: [item('gone', 0, { sorted: true, state: 'dropped' as const })],
    written: new Map([
      ['style', [w]],
      ['dont', [w2]],
    ]),
  }
  const p = sortPrompt(input)
  assert.match(p, /R1｜x 技能｜改完先问用户/)
  assert.match(p, /R2｜AGENTS\.md/)
  const r = applySort(
    reply([
      { id: 'N1', opposite: 'N2' },
      { id: 'N2', against: 'R1' },
      { id: 'N3', known: 'R2' },
      { id: 'E1', same: 'N1' },
    ]),
    input,
  )
  const by = new Map(r.items.map((i) => [i.id, i]))
  assert.equal(by.get('ask')!.opposite?.text, '原话 dont')
  assert.equal(by.get('dont')!.opposite, undefined)
  assert.deepEqual(by.get('dont')!.against, w2)
  assert.deepEqual([by.get('style')!.kind, by.get('style')!.known], ['known', w])
  // 只认 N 开头的回答：以前的不会被模型改掉
  assert.equal(r.items.length, 4)
  assert.ok(r.items.every((i) => i.sorted))
  // 读不懂的原样留着，下次还能整理
  const bad = applySort('不知道', input)
  assert.ok(bad.error)
  assert.ok(bad.items.filter((i) => !i.sorted).length === 3)
})

test('整理：管得宽的不并进只管一处的；用户处理过的收下新说的、状态不变；改口又改回来的不再标', () => {
  const same = (list: HistoryItem[], old: HistoryItem[] = []) =>
    applySort(reply([{ id: 'N1', same: old.length ? 'E1' : 'N2' }]), { fresh: list, old, written: none }).items
  const wide = item('wide', 1)
  const one = item('one', 5, { kind: 'place', paths: ['a.ts'] })
  assert.deepEqual(
    same([wide, one]).map((i) => [i.id, i.kind]),
    [
      ['wide', 'rule'],
      ['one', 'place'],
    ],
  )
  for (const more of [{ state: 'dropped' as const }, { state: 'recorded' as const }, { edited: true }]) {
    const old = item('old', 0, { ...more, title: '用户改过的', paths: ['x.ts'], sorted: true })
    const [r, ...rest] = same([item('again', 9, { kind: 'place', paths: ['y.ts'] })], [old])
    assert.deepEqual([rest.length, r.id, r.title, r.state, r.quotes.length], [0, 'old', '用户改过的', old.state, 2])
  }
  // 记下的、说记错了的是那一处，新说的通用规矩照样列出来
  for (const state of ['dropped', 'recorded'] as const) {
    const old = item('one', 0, { kind: 'place', paths: ['a.ts'], state, sorted: true })
    assert.deepEqual(
      same([item('wide', 9)], [old]).map((i) => [i.id, i.state]),
      [
        ['one', state],
        ['wide', 'new'],
      ],
    )
  }
  // 9 号改口，10 号又说回来
  const flip = item('flip', 1, { sorted: true, opposite: item('no', 9).quotes[0] })
  assert.ok(same([item('x', 5)], [flip])[0].opposite)
  assert.equal(same([item('x', 10)], [flip])[0].opposite, undefined)
  // 范围没核对上的不算「哪儿都适用」：和写了文件的合起来，用写了的
  const [r] = same([item('lost', 1, { lost: ['x/'] }), item('b', 5, { paths: ['b.ts'] })])
  assert.deepEqual([r.paths, r.lost], [['b.ts'], undefined])
})

test('整理：以前找到的太多时，只带和这一批像的', () => {
  const old = Array.from({ length: SORT_OLD + 40 }, (_, i) => item(`第${i}条存盘规矩`, i, { sorted: true }))
  const mark = item('表头固定不动', 90, { sorted: true })
  const got = oldFor([item('表头不要固定', 99)], [...old, mark])
  assert.ok(got.includes(mark) && got.length <= SORT_OLD, String(got.length))
  assert.equal(oldFor([], old.slice(0, SORT_OLD)).length, SORT_OLD)
})

test('记成教训：起因只写次数和日期，不写原话；改的时候写得太长、太多说得清楚', () => {
  const i = item('a', 1, { commands: ['npm run test:e2e -- --failed', 'git'] })
  assert.equal(historyCause(i), '用户 2026-11-01 说的')
  const twice = { ...i, quotes: [...i.quotes, { ...i.quotes[0], at: at(60 * 30) }] }
  assert.equal(historyCause(twice), '用户说过 2 次，最近是 2026-11-01、2026-11-02')
  const { l } = lessonOf(twice)
  assert.ok(!JSON.stringify(l).includes('原话'))
  assert.deepEqual(l!.triggers.commands, ['npm run test:e2e'])

  assert.deepEqual(editProblems({ rule: '只改了说明' }), [])
  const long = '长'.repeat(31)
  const all = editProblems({ title: ' ', commands: Array(11).fill('x'), keywords: [long, ...Array(8).fill('x')] })
  assert.deepEqual(all, ['标题不能为空', '命令最多 10 个', '关键词最多 8 个', `「${long}…」太长了，每个不超过 30 字`])
  const title = '题'.repeat(80)
  assert.deepEqual([editProblems({ title }), editProblems({ title }, true)], [[], ['标题不超过 60 字']])
})

const conv = (id: string, mins: number[], more: Partial<HistoryTalk> = {}): HistoryTalk => ({
  id,
  title: id,
  said: mins.map((m) => ({ at: at(m), len: 20 })),
  busy: false,
  ...more,
})

test('挑对话：没看过的、看过又说了话的，最近的在前；在跑的、没说几个字的不看', () => {
  const talks = [
    conv('old', [1]),
    conv('new', [30]),
    conv('seen', [2, 3]),
    conv('again', [2, 20]),
    conv('busy', [40], { busy: true }),
    conv('ok', [50], { said: [{ at: at(50), len: 2 }] }),
    // 剩下的话再少，上次没看成的也能再看
    conv('bad', [10], { said: [{ at: at(10), len: 2 }] }),
  ]
  const convs: HistoryConv[] = [
    { id: 'seen', title: '', at: at(3) },
    { id: 'again', title: '', at: at(2) },
    { id: 'bad', title: '', at: '', error: '超时' },
  ]
  assert.deepEqual(
    pickTalks(talks, convs, 'more').map((x) => x.id),
    ['new', 'again', 'old'],
  )
  assert.deepEqual(
    pickTalks(talks, convs, 'retry').map((x) => x.id),
    ['bad'],
  )
  assert.deepEqual(pickTalks(talks, convs, 'sort'), [])
})

test('估价：说得多的按段算，合并那一步、关不掉的思考都算上', () => {
  const use = (o: Partial<Parameters<typeof scanTokens>[0]>) =>
    scanTokens({ talks: [], convs: [], waiting: 0, old: 0, thinks: false, ...o })
  assert.deepEqual(use({}), { input: 0, output: 0 })
  const one = use({ talks: [conv('a', [1])] })
  assert.ok(one.input > 2000 && one.input < 6000, String(one.input))
  const long = use({
    talks: [
      conv(
        'b',
        Array.from({ length: 95 }, (_, i) => i),
      ),
    ],
  })
  assert.ok(long.input > one.input * 2 && long.output > one.output)
  const sort = use({ waiting: 10 })
  assert.ok(sort.input > 0 && sort.input < use({ waiting: 10, old: 50 }).input)
  assert.ok(use({ waiting: 10, thinks: true }).output > sort.output)
})
