/** 「挂载到 Agent」的界面计算：点一下以后先怎么显示、哪几格勾不了。联动规则本身的测试在 shared/mounts。运行：npm run test:unit */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PermRow } from '@shared/external/perms'
import type { MountItem } from '@shared/mounts/items'
import { categoryState } from '@shared/mounts/picks'
import type { MountAgentRow, MountsState } from '@shared/mounts/schema'
import {
  blockedFor,
  canRewrite,
  factsFor,
  groupsOf,
  movedCopies,
  permGroups,
  pickDiff,
  pickLocally,
  recommendedFor,
  worstProblem,
  writesByFile,
} from './view.ts'

const item = (id: string, more: Partial<MountItem> = {}): MountItem => ({
  id,
  kind: id.startsWith('tool:') ? 'tool' : id.startsWith('mcp:') ? 'mcp' : 'skill',
  category: 'image',
  name: id.split(':')[1],
  desc: '',
  source: 'plugin',
  recommend: false,
  requires: [],
  ...more,
})
const row = (more: Partial<MountAgentRow> = {}): MountAgentRow => ({
  cli: 'a',
  name: 'A',
  native: true,
  status: 'mounted',
  installed: true,
  skillCall: '/{name}',
  caps: [],
  checked: [],
  fresh: [],
  blocked: {},
  problems: [],
  writes: [],
  conflicts: [],
  ...more,
})
const TOOL = item('tool:gpt.image', { recommend: true, unlessNative: 'image' })
const SKILL = item('skill:gpt-image', { recommend: true, unlessNative: 'image', requires: [TOOL.id] })
const OTHER = item('skill:other')
const items = [TOOL, SKILL, OTHER]
const state = (...agents: MountAgentRow[]): MountsState => ({ dir: '/m', items, agents, categoryOf: {} })
const checkedOf = (s: MountsState, cli = 'a') => [...s.agents.find((x) => x.cli === cli)!.checked].sort()

test('点一格马上带上联动，只动这一列', () => {
  const s0 = state(row(), row({ cli: 'b', checked: [OTHER.id] }))
  const on = pickLocally(s0, 'a', { [SKILL.id]: true })
  assert.deepEqual(checkedOf(on.state), [SKILL.id, TOOL.id].sort())
  assert.deepEqual(on.alsoOn, ['gpt.image'])
  assert.deepEqual(checkedOf(on.state, 'b'), [OTHER.id])
  // 取消工具，离不开它的技能一起取消
  const off = pickLocally(on.state, 'a', { [TOOL.id]: false })
  assert.deepEqual(checkedOf(off.state), [])
  assert.deepEqual(off.alsoOff, ['gpt-image'])
  // 取消过的推荐条目，点别的格子时不能因为「没选过的跟着推荐走」又亮回来
  assert.deepEqual(checkedOf(pickLocally(off.state, 'a', { [OTHER.id]: true }).state), [OTHER.id])
})

test('工具在这个 Agent 上用不了：技能也灰掉，整组仍然到得了全勾', () => {
  const r = row({ blocked: { [TOOL.id]: 'taken' } })
  assert.deepEqual(
    [...blockedFor(items, r)],
    [
      [TOOL.id, 'taken'],
      [SKILL.id, 'needs-group'],
    ],
  )
  const after = pickLocally(state(r), 'a', { [OTHER.id]: true })
  assert.equal(categoryState(items, new Set(checkedOf(after.state)), factsFor(items, r)), 'all')
  // 要用的工具根本不在清单里（插件关了）也一样
  assert.equal(blockedFor([SKILL], row()).get(SKILL.id), 'needs-group')
})

test('推荐的那一套：Agent 自己会的不默认勾；撤销恢复推荐时只改不一样的', () => {
  assert.deepEqual([...recommendedFor(items, row())].sort(), [SKILL.id, TOOL.id].sort())
  assert.deepEqual([...recommendedFor(items, row({ caps: ['image'] }))], [])
  assert.deepEqual(pickDiff(['x', 'y'], ['y', 'z']), { x: false, z: true })
})

test('分组按注册表的顺序，空的不要，不认识的归「我的」', () => {
  const list = [item('skill:z', { category: '新版本才有的' }), OTHER, item('skill:c', { category: 'common' })]
  assert.deepEqual(
    groupsOf(list).map((g) => [g.category.id, g.items.map((x) => x.name)]),
    [
      ['common', ['c']],
      ['image', ['other']],
      ['mine', ['z']],
    ],
  )
})

test('问题只有「被别的文件顶替」时重写没用；胶囊写最要紧的那个', () => {
  const p = (...codes: ('overridden' | 'changed' | 'unreadable')[]) => ({
    status: 'broken' as const,
    problems: codes.map((code) => ({ code, file: 'f' })),
  })
  assert.equal(canRewrite(p('overridden')), false)
  assert.equal(canRewrite(p('overridden', 'changed')), true)
  assert.equal(worstProblem(p('changed', 'unreadable').problems), 'unreadable')
})

test('勾上以前单独装过的技能：移走的才说；没挂着只是记下来、前一下已经说过的不说', () => {
  const before = row({ copies: ['other', 'gpt-image'], checked: [SKILL.id] })
  assert.deepEqual(movedCopies(before, row()), ['other'])
  // 没挂着：变成「挂载时会移走」，那一份还在
  const waiting = row({ conflicts: [{ skill: 'other', path: '/x/other', state: 'same' }] })
  assert.deepEqual(movedCopies(before, waiting), [])
})

test('同一个文件的几处合到一起，顺序不变', () => {
  const w = (file: string, text: string) => ({ kind: 'json-key' as const, file, text })
  assert.deepEqual(
    writesByFile([w('s.json', '1'), w('a.md', '2'), w('s.json', '3')]).map((x) => [
      x.file,
      x.writes.map((y) => y.text),
    ]),
    [
      ['s.json', ['1', '3']],
      ['a.md', ['2']],
    ],
  )
})

test('外面能做什么：只列挂着的 Agent 勾了的那几组用得到的，按属于谁分段', () => {
  const perm = (id: string, from: string, ...on: string[]): PermRow => ({
    id,
    label: id,
    desc: '',
    from,
    level: 'allow',
    default: 'allow',
    items: on,
  })
  const rows = [
    perm('p.read', '面板', 'tool:p.a', 'tool:p.b'),
    perm('p.write', '面板', 'tool:p.c'),
    perm('u.x', 'UE', 'tool:u.e'),
  ]
  const shown = (...agents: MountAgentRow[]) => permGroups(rows, agents).map((g) => [g.from, g.rows.map((r) => r.id)])
  const checked = ['tool:p.b', 'tool:u.e']
  assert.deepEqual(shown(row({ checked })), [
    ['面板', ['p.read']],
    ['UE', ['u.x']],
  ])
  // 坏了一处的还挂着；没挂、旧挂法和只能写文字的没有工具
  assert.equal(shown(row({ checked, status: 'broken' })).length, 2)
  assert.deepEqual(shown(row({ checked, status: 'unmounted' }), row({ checked, status: 'legacy' })), [])
  assert.deepEqual(shown(row({ checked, native: false })), [])
})
