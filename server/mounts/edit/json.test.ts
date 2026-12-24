/** 按原文改 JSON：只多出自己那几个键，拿掉以后和原来逐字相同（ADR 0113） */
import assert from 'node:assert/strict'
import test from 'node:test'
import type { MountWrite } from '../../../shared/mounts/ledger.ts'
import { FileError } from './errors.ts'
import { addJsonItem, covers, dropJsonItem, dropJsonKey, jsonAt, parseJson, setJsonKey } from './json.ts'
import { dropWrite, pickTrace, putWrite, traceOf, type TextWant, type TextWrite } from './writes.ts'

const file = 'settings.json'
const WANTS: TextWant[] = [
  { kind: 'json-key', file, path: ['markets', 'agent-panel'], value: { source: { source: 'directory', path: '/m' } } },
  { kind: 'json-key', file, path: ['plugins', 'agent-panel@agent-panel'], value: true },
  { kind: 'json-item', file, path: ['permissions', 'allow'], value: 'mcp__a' },
  { kind: 'json-item', file, path: ['permissions', 'allow'], value: 'mcp__b' },
]

function mount(text: string, wants = WANTS) {
  const trace = traceOf([])
  const writes: MountWrite[] = []
  for (const w of wants) {
    const r = putWrite(text, w, undefined, trace)!
    text = r.text
    if (r.write) writes.push(r.write)
  }
  for (const w of writes)
    if (w.kind === 'json-key' || w.kind === 'json-item') Object.assign(w, pickTrace(trace, w.path))
  return { text, writes: writes as TextWrite[] }
}
const undo = (text: string, writes: TextWrite[]) => writes.reduce((x, w) => dropWrite(x, w, traceOf(writes))!, text)

const BEFORE: Record<string, string> = {
  两格缩进: '{\n  "model": "opus"\n}\n',
  没有结尾换行: '{\n  "model": "opus"\n}',
  四格缩进: '{\n    "model": "opus",\n    "env": {\n        "A": "1"\n    }\n}\n',
  tab: '{\n\t"model": "opus"\n}\n',
  CRLF: '{\r\n  "model": "opus",\r\n  "env": { "A": "1" }\r\n}\r\n',
  BOM: '\ufeff{\n  "model": "opus"\n}\n',
  写在一行: '{"model":"opus","env":{"A":"1"}}',
  一行带空格: '{ "model": "opus" }\n',
  空文件: '',
  只有换行: '\n\n',
  空对象: '{}',
  空对象带换行: '{\n}\n',
  上级已经有别的:
    '{\n  "markets": {\n    "mine": { "source": { "source": "github", "repo": "a/b" } }\n  },\n  "permissions": {\n    "allow": ["Bash(ls:*)"],\n    "deny": []\n  }\n}\n',
  数组一行一个:
    '{\n  "permissions": {\n    "allow": [\n      "Bash(ls:*)",\n      "WebFetch"\n    ]\n  },\n  "z": 1\n}\n',
  数组写在一行: '{\n  "permissions": { "allow": ["A", "B"] }\n}\n',
  上级是空的: '{\n  "markets": {},\n  "plugins": { },\n  "permissions": {\n    "allow": [\n    ]\n  }\n}\n',
  键名里有转义: '{\n  "a\\"b": "c\\\\",\n  "中文": "\\u4e2d {[,]}"\n}\n',
}

test('写上再拿掉，和原来逐字相同；写着的时候原来的键都在、整份读得通', () => {
  for (const [name, before] of Object.entries(BEFORE)) {
    const m = mount(before)
    const now = parseJson(m.text)
    for (const [k, v] of Object.entries(parseJson(before)))
      if (!['markets', 'plugins', 'permissions'].includes(k)) assert.deepEqual(now[k], v, name)
    assert.deepEqual(jsonAt(m.text, ['plugins', 'agent-panel@agent-panel']), true, name)
    assert.deepEqual((jsonAt(m.text, ['permissions', 'allow']) as string[]).slice(-2), ['mcp__a', 'mcp__b'], name)
    if (before.includes('\r\n')) assert.ok(!/[^\r]\n/.test(m.text), `${name}：换行跟着文件走`)
    assert.equal(undo(m.text, m.writes), before, name)
    // 先撤哪一处都一样
    assert.equal(undo(m.text, [...m.writes].reverse()), before, `${name}（倒着撤）`)
  }
})

test('新加的内容跟着文件的排版：缩进、换行、写在一行里的接着写一行', () => {
  assert.equal(
    setJsonKey('{\n\t"a": 1\n}\n', ['m', 'k'], { x: [1] }).text,
    '{\n\t"a": 1,\n\t"m": {\n\t\t"k": {\n\t\t\t"x": [\n\t\t\t\t1\n\t\t\t]\n\t\t}\n\t}\n}\n',
  )
  assert.equal(setJsonKey('{"a":1}', ['m', 'k'], true).text, '{"a":1,"m":{"k":true}}')
  assert.equal(addJsonItem('{\n  "p": ["A", "B"]\n}', ['p'], 'C').text, '{\n  "p": ["A", "B", "C"]\n}')
})

test('挂上以后用户和 CLI 又改了别的地方：只拿掉自己的，他们改的留着', () => {
  const m = mount('{\n  "model": "opus"\n}\n')
  // CLI 整份重排成紧凑的写法、又加了键
  const later = JSON.stringify({ ...parseJson(m.text), theme: 'dark' })
  assert.equal(undo(later, m.writes), '{"model":"opus","theme":"dark"}')
  // 用户在面板新建的上级里加了自己的一项：上级留着
  const mine = setJsonKey(m.text, ['plugins', 'mine@x'], true).text
  assert.deepEqual(parseJson(undo(mine, m.writes)), { model: 'opus', plugins: { 'mine@x': true } })
  // 用户自己先把我们的删了：不报错，也不多删
  assert.equal(undo('{\n  "model": "opus"\n}\n', m.writes), '{\n  "model": "opus"\n}\n')
  assert.equal(undo('', m.writes), '')
})

test('用户自己已经写过一样的放行：不记账，卸下时不删他的', () => {
  const before = '{ "permissions": { "allow": ["mcp__a"] } }'
  const m = mount(before, [WANTS[2]])
  assert.deepEqual([m.text, m.writes], [before, []])
  assert.equal(addJsonItem(before, ['permissions', 'allow'], 'mcp__a').added, false)
})

test('换掉值：原位换，前后不动；CLI 往里补的字段不算改过', () => {
  const text = '{\n  "m": {\n    "k": { "p": "/old" },\n    "z": 1\n  }\n}\n'
  assert.equal(
    setJsonKey(text, ['m', 'k'], { p: '/new' }).text,
    text.replace('/old', '/new').replace('{ "p"', '{"p"').replace('"p": "/new" }', '"p": "/new"}'),
  )
  assert.ok(covers({ source: { path: '/m' }, autoUpdate: true }, { source: { path: '/m' } }))
  assert.ok(!covers({ source: { path: '/x' } }, { source: { path: '/m' } }))
  assert.ok(!covers(undefined, true) && !covers(false, true))
})

test('读不通、那一层不是对象：抛错，不写', () => {
  for (const bad of ['{ // 注释\n "a": 1 }', '{"a": 1,}', '[]', '{"a"', '"x"'])
    assert.throws(
      () => setJsonKey(bad, ['m', 'k'], 1),
      (e) => e instanceof FileError && e.code === 'unreadable',
      bad,
    )
  const shape = (e: unknown) => e instanceof FileError && e.code === 'shape' && e.detail === 'permissions'
  assert.throws(() => addJsonItem('{"permissions": "x"}', ['permissions', 'allow'], 'a'), shape)
  assert.throws(() => setJsonKey('{"permissions": []}', ['permissions', 'allow'], 'a'), shape)
})

test('同一个键写了两遍：按生效的那一个（后面的）改', () => {
  const text = '{ "m": { "k": 1 }, "m": { "k": 2, "o": 3 } }'
  assert.equal(dropJsonKey(text, ['m', 'k'], { made: [], blank: [] }), '{ "m": { "k": 1 }, "m": { "o": 3 } }')
  assert.equal(dropJsonItem('{ "a": ["x", "y", "x"] }', ['a'], 'x', { made: [], blank: [] }), '{ "a": ["x", "y"] }')
})
