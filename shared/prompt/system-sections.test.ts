import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  joinSystem,
  knownSystem,
  nextSystem,
  systemHashes,
  systemPatch,
  type SystemSection,
  type SystemSent,
} from './system-sections.ts'

const secs = (o: Record<string, string | [string, string]>): SystemSection[] =>
  Object.entries(o).map(([key, v]) =>
    Array.isArray(v) ? { key, title: `名-${key}`, text: v[0], mark: v[1] } : { key, title: `名-${key}`, text: v },
  )
const title = (k: string) => `名-${k}`
const base = { doc: '全局说明', role: '角色甲', lang: '用中文' }

test('没变就一个字都不补；变了只补那一段，并说明替换同名的', () => {
  const known = systemHashes(secs(base))
  assert.equal(systemPatch(secs(base), known, title), '')
  const patch = systemPatch(secs({ ...base, role: '角色乙' }), known, title)
  assert.match(patch, /以下替换之前的同名规则/)
  assert.match(patch, /<规则 名称="名-role">\n角色乙\n<\/规则>/)
  assert.doesNotMatch(patch, /全局说明|用中文|角色甲/)
})

test('新加的段落补上，去掉的段落说明作废', () => {
  const known = systemHashes(secs(base))
  const patch = systemPatch(secs({ role: '角色甲', lang: '用中文', user: '称呼小明', doc: '' }), known, title)
  assert.match(patch, /<规则 名称="名-user">/)
  assert.match(patch, /已经取消、不要再照着做的规则：「名-doc」/)
  assert.doesNotMatch(patch, /角色甲/)
})

test('没记过的旧会话不补：不知道里面是哪一版，不把全文重发一遍', () => {
  assert.equal(systemPatch(secs(base), undefined, title), '')
  assert.equal(knownSystem(undefined, 's1', false), undefined)
  assert.equal(knownSystem({ session: 's0', now: {} }, 's1', false), undefined, '记的是另一个会话')
})

test('只有技能目录的路径变了：指纹按去掉路径的文字算，不重发角色', () => {
  const a = secs({ role: ['角色，技能在 /x/aaa', '角色'] })
  const b = secs({ role: ['角色，技能在 /x/bbb', '角色'] })
  assert.notEqual(joinSystem(a), joinSystem(b))
  assert.equal(systemPatch(b, systemHashes(a), title), '')
})

test('一串改动：补过的记住，改回去也要再补；分叉后补过的段再补一次', () => {
  const h = (role: string) => systemHashes(secs({ ...base, role }))
  let rec: SystemSent = nextSystem({
    session: 's1',
    sent: h('甲'),
    resumed: false,
    fork: false,
    patched: false,
    prev: undefined,
  })
  assert.deepEqual(rec, { session: 's1', now: h('甲') })
  // 改成乙：补发一次
  rec = nextSystem({ session: 's1', sent: h('乙'), resumed: true, fork: false, patched: true, prev: rec })
  assert.deepEqual(rec, { session: 's1', now: h('乙'), patched: ['role'] })
  assert.equal(systemPatch(secs({ ...base, role: '乙' }), knownSystem(rec, 's1', false), title), '')
  // 改回甲：会话里最近一次说的是乙，要再补
  assert.match(systemPatch(secs({ ...base, role: '甲' }), knownSystem(rec, 's1', false), title), /甲/)
  // 从补发之前分叉：补发的那条被截掉了，会话里只剩甲，要重新补乙
  assert.match(systemPatch(secs({ ...base, role: '乙' }), knownSystem(rec, 's1', true), title), /乙/)
  const forked = nextSystem({ session: 's2', sent: h('乙'), resumed: true, fork: true, patched: true, prev: rec })
  assert.deepEqual(forked, { session: 's2', now: h('乙'), patched: ['role'] })
  assert.equal(
    systemPatch(secs({ ...base, role: '乙' }), knownSystem(forked, 's2', false), title),
    '',
    '分叉后只补一次',
  )
  // 这一轮补不了（压缩、审查、原样发的 /命令）：记录不动，下一轮照旧补
  const skipped = nextSystem({ session: 's1', sent: h('丙'), resumed: true, fork: false, patched: false, prev: rec })
  assert.deepEqual(skipped, rec)
  // 改回甲之后再分叉：留下的可能只到「改成乙」那条，甲要再说一次；分叉那一轮补不了的，下一轮补
  rec = nextSystem({ session: 's1', sent: h('甲'), resumed: true, fork: false, patched: true, prev: rec })
  assert.match(systemPatch(secs({ ...base, role: '甲' }), knownSystem(rec, 's1', true), title), /甲/)
  const raw = nextSystem({ session: 's3', sent: h('甲'), resumed: true, fork: true, patched: false, prev: rec })
  assert.match(systemPatch(secs({ ...base, role: '甲' }), knownSystem(raw, 's3', false), title), /甲/)
  // 补发过、现在没有了的段：分叉后说明取消
  const gone = nextSystem({
    session: 's1',
    sent: systemHashes(secs({ ...base, user: '称呼小明' })),
    resumed: true,
    fork: false,
    patched: true,
    prev: rec,
  })
  assert.match(systemPatch(secs({ ...base, role: '甲' }), knownSystem(gone, 's1', true), title), /「名-user」/)
  // 没记过的旧会话：拿这次的当基准
  assert.deepEqual(
    nextSystem({ session: 's9', sent: h('丙'), resumed: true, fork: false, patched: false, prev: undefined }),
    { session: 's9', now: h('丙') },
  )
})
