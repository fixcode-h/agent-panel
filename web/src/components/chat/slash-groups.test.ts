import assert from 'node:assert/strict'
import test from 'node:test'
import { builtinCommands } from '@shared/commands'
import { noteUsed, recentNames, slashRows, type SlashItem } from './slash-groups'

const DAY = 86_400_000
const now = Date.UTC(2026, 11, 23)
const builtin = builtinCommands().map((x): SlashItem => ({ ...x, group: 'builtin' }))
const others: SlashItem[] = [
  { name: 'my-release', description: '', group: 'command' },
  { name: 'pdf-tools', description: '', group: 'skill' },
]
const rows = (o: { kw?: string; recent?: string[]; expanded?: boolean }) =>
  slashRows({ builtin, others, kw: o.kw ?? '', recent: new Set(o.recent), expanded: !!o.expanded })
const names = (l: SlashItem[]) => l.map((x) => (x.group === 'more' ? '…' : x.name))

test('刚打「/」：只列会用到面板功能的命令，其余收成一行，自己的命令和 Skill 还在后面', () => {
  assert.deepEqual(names(rows({})), [
    ...['compact', 'review', 'impl', 'design', 'sub', 'bug', 'learn', 'createtool'],
    ...['…', 'my-release', 'pdf-tools'],
  ])
  assert.equal(rows({}).find((x) => x.group === 'more')?.hint, String(builtin.length - 8))
})

test('展开「更多」：一条命令都不少，也不重复', () => {
  const all = names(rows({ expanded: true }))
  assert.equal(new Set(all).size, all.length)
  assert.deepEqual([...all].sort(), [...builtin, ...others].map((x) => x.name).sort())
})

test('近期用过的挪到「常用」，不在「更多」里再出现', () => {
  const l = rows({ recent: ['commit'], expanded: true })
  assert.equal(l.find((x) => x.name === 'commit')?.group, 'builtin')
  assert.equal(l.filter((x) => x.name === 'commit').length, 1)
})

test('打了字就在全部命令里找：收着的也搜得到，开头对上的在前', () => {
  assert.ok(names(rows({ kw: 'chan' })).includes('changelog'))
  const l = names(rows({ kw: 're' }))
  assert.ok(!l.includes('…'))
  assert.ok(l.indexOf('refactor') < l.indexOf('security-review'))
  assert.ok(l.includes('my-release'))
})

test('↑↓ 的顺序就是显示的顺序：同一组的行挨在一起，有开头对上的组排前面，组里也是开头对上的在前', () => {
  const mixed: SlashItem[] = [
    { name: 'code-review-lite', description: '', group: 'skill' },
    { name: 'my-release', description: '', group: 'command' },
    { name: 'repo-map', description: '', group: 'skill' },
    { name: 'tool:release', description: '', group: 'tool' },
  ]
  const at = (kw: string) => slashRows({ builtin, others: mixed, kw, recent: new Set(), expanded: false })
  for (const kw of ['', 're', 'my', 'e']) {
    const g = at(kw).map((x) => x.group)
    // 每组只出现一段：页面按组画，断成两段的话按 ↓ 会跳到别的组再跳回来
    assert.equal(g.filter((x, i) => x !== g[i - 1]).length, new Set(g).size, `「${kw}」${g.join(' ')}`)
  }
  const skills = at('re').filter((x) => x.group === 'skill')
  assert.deepEqual(names(skills), ['repo-map', 'code-review-lite'])
  // 自己的命令开头对上、内置的只是中间含着：回车选中的还是开头对上的那条
  assert.equal(
    slashRows({ builtin, others: mixed, kw: 'repo', recent: new Set(), expanded: false })[0].name,
    'repo-map',
  )
  assert.equal(at('my')[0].name, 'my-release')
})

test('近期：30 天内、最多 6 条，只记收在「更多」里的内置命令', () => {
  let used = noteUsed({ old: now - 40 * DAY }, '/commit 顺便改下标题', now)!
  assert.deepEqual(used, { commit: now })
  for (const text of ['/bug 白屏', '/my-release', '提交一下 /commit', '/commitx'])
    assert.equal(noteUsed(used, text, now), undefined)
  for (const [i, n] of ['fix', 'test', 'plan', 'docs', 'pr', 'merge'].entries())
    used = noteUsed(used, `/${n}`, now + (i + 1) * DAY)!
  assert.deepEqual([...recentNames(used, now + 7 * DAY)], ['merge', 'pr', 'docs', 'plan', 'test', 'fix'])
  assert.equal(recentNames(used, now + 40 * DAY).size, 0)
})
