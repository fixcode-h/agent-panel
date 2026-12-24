/** 按原文改 TOML：接在末尾，撤掉以后和原来逐字相同；CLI 后来加的表不跟着走（ADR 0113） */
import assert from 'node:assert/strict'
import test from 'node:test'
import { FileError } from './errors.ts'
import {
  appendTomlTable,
  markedTables,
  parseTomlText,
  removeTomlTable,
  replaceTomlTable,
  tomlAt,
  tomlTableState,
} from './toml.ts'

const MARK = '# agent-panel:mount 说明'
const T = 'mcp_servers.gptimage'
const BLOCK = `${MARK}\n[${T}]\ncommand = "node"\nargs = ["C:\\\\x.mjs"]\nenv_vars = ["A"]\n\n[${T}.env]\nTOKEN = "sk-xxxx"`

const BEFORE: Record<string, string> = {
  空文件: '',
  平常的: 'model = "gpt-5"\n\n[projects."/a b"]\ntrust_level = "trusted"\n',
  没有结尾换行: 'model = "gpt-5"',
  结尾好几个空行: 'model = "gpt-5"\n\n\n',
  只有注释: '# 我的配置\n',
  CRLF: 'model = "gpt-5"\r\n\r\n[tui]\r\ntheme = "dark"\r\n',
  BOM: '\ufeffmodel = "gpt-5"\n',
  多行字符串里像表头: 'p = """\n[mcp_servers.gptimage]\nx = 1\n"""\nq = \'\'\'\n[a]\'\'\'\n',
  已有别的服务: '[mcp_servers.mine]\ncommand = "x" # 注释\n  [mcp_servers.mine.env]\n  A = "1"\n',
  数组表和内联表:
    '[[skills.config]]\npath = "/a"\nenabled = false\n[[skills.config]]\nx = { a = 1, "b.c" = [1, 2,\n 3] }\nd = 2026-12-24T10:00:00Z\n',
}

const undo = (text: string, w: Parameters<typeof removeTomlTable>[1]) => removeTomlTable(text, w)

test('接上再撤掉，和原来逐字相同', () => {
  for (const [name, before] of Object.entries(BEFORE)) {
    const m = appendTomlTable(before, T, BLOCK)
    assert.ok(m.text.startsWith(before), name)
    assert.deepEqual(tomlAt(m.text, T), {
      command: 'node',
      args: ['C:\\x.mjs'],
      env_vars: ['A'],
      env: { TOKEN: 'sk-xxxx' },
    })
    if (before.includes('\r\n')) assert.ok(!/[^\r]\n/.test(m.text), '换行跟着文件走')
    assert.equal(tomlTableState(m.text, m.write), 'ok', name)
    assert.equal(undo(m.text, m.write), before, name)
  }
})

test('接了两张：先撤哪一张都行，另一张还在', () => {
  for (const before of ['model = "x"', 'model = "x"\n', '']) {
    const a = appendTomlTable(before, T, BLOCK)
    const b = appendTomlTable(a.text, 'mcp_servers."我 的"', `${MARK}\n[mcp_servers."我 的"]\nurl = "http://x"`)
    // 先撤前一张：后一张接过它前面补的空行，再撤时照样和最早的原文对上
    const rest = { ...b.write }
    const onlyB = removeTomlTable(b.text, a.write, [rest])!
    assert.equal(tomlAt(onlyB, T), undefined)
    assert.equal(tomlTableState(onlyB, rest), 'ok')
    assert.equal(undo(onlyB, rest), before)
    assert.equal(undo(undo(b.text, b.write)!, a.write), before)
  }
  // 挂着的时候整份换过换行（编辑器、git 的 autocrlf）：账上的原文还是旧的换行，照样认得出、不多留一个空行
  const a = appendTomlTable('model = "x"\n', T, BLOCK)
  const b = appendTomlTable(a.text, 'mcp_servers.docs', `${MARK}\n[mcp_servers.docs]\nurl = "http://x"`)
  const rest = { ...b.write }
  const crlf = removeTomlTable(b.text.replaceAll('\n', '\r\n'), a.write, [rest])!
  assert.equal(undo(crlf, rest), 'model = "x"\r\n')
  // 只有一个 BOM 的文件：说明注释跟在它后面，也要一起拿掉
  const bom = appendTomlTable('\ufeff', T, BLOCK)
  assert.equal(undo(bom.text, bom.write), '\ufeff')
})

test('CLI 后来加的表插在后面、排版被重排过：只拿掉我们这一张', () => {
  const before = 'model = "gpt-5"\n'
  const m = appendTomlTable(before, T, BLOCK)
  const added = '\n[projects."/w"]\ntrust_level = "trusted"\n\n[tui.model_availability_nux]\n"gpt-5" = 1\n'
  assert.equal(undo(m.text + added, m.write), before + added)
  // 前面也被加了一行
  const head = m.text.replace('model = "gpt-5"\n', 'model = "gpt-5"\napproval_policy = "never"\n')
  assert.equal(undo(head, m.write), 'model = "gpt-5"\napproval_policy = "never"\n')
  // 子表被挪到了别的表后面、注释丢了
  const moved = `model = "gpt-5"\n\n[${T}]\nargs = ["C:\\\\x.mjs"]\ncommand = "node"\nenv_vars = ["A"]\n\n[tui]\na = 1\n\n[${T}.env]\nTOKEN = "sk-xxxx"\n`
  assert.equal(tomlTableState(moved, m.write), 'ok')
  assert.deepEqual(parseTomlText(undo(moved, m.write)!), { model: 'gpt-5', tui: { a: 1 } })
  // 原文没有结尾换行、后面又接了东西：两行不能粘在一起
  const tight = appendTomlTable('model = "x"', T, BLOCK)
  assert.equal(undo(`${tight.text}[tui]\na = 1\n`, tight.write), 'model = "x"\n[tui]\na = 1\n')
})

test('用户改过我们那一张就看得出来；没改内容、只换了排版不算', () => {
  const m = appendTomlTable('', T, BLOCK)
  const state = (from: string, to: string) => tomlTableState(m.text.replace(from, to), m.write)
  assert.equal(state('"node"', '"bun"'), 'changed')
  assert.equal(state('env_vars', 'enabled = false\nenv_vars'), 'changed')
  assert.equal(state('command =', '# 我加的说明\ncommand ='), 'changed')
  assert.equal(state('command = ', 'command   =   '), 'ok')
  assert.equal(tomlTableState(m.text.replaceAll('\n', '\r\n'), m.write), 'ok')
  // 加了一张子表也是改过；撤的时候（用户确认过）连它一起
  const sub = `${m.text}\n[${T}.tools.a]\napproval_mode = "auto"\n`
  assert.equal(tomlTableState(sub, m.write), 'changed')
  assert.equal(undo(sub, m.write), '')
  assert.equal(tomlTableState('model = "x"\n', m.write), 'missing')
  // 改写成拆不出来的样子（点号键）：不硬拆
  const dotted = `[mcp_servers]\ngptimage = { command = "node", args = ["C:\\\\x.mjs"], env_vars = ["A"], env = { TOKEN = "sk-xxxx" } }\n`
  assert.equal(tomlTableState(dotted, m.write), 'changed')
  assert.equal(undo(dotted, m.write), undefined)
})

test('原位换成新的：前后不动', () => {
  const m = appendTomlTable('a = 1\n', T, BLOCK)
  const next = replaceTomlTable(`${m.text}\n[tui]\nb = 2\n`, m.write, `${MARK}\n[${T}]\nurl = "http://y"`)!
  assert.equal(next.text, `a = 1\n\n${MARK}\n[${T}]\nurl = "http://y"\n\n[tui]\nb = 2\n`)
  assert.equal(undo(next.text, { ...m.write, text: next.body }), 'a = 1\n\n[tui]\nb = 2\n')
})

test('账本丢了：靠说明注释认出面板写的表', () => {
  const { text } = appendTomlTable('[mcp_servers.mine]\ncommand = "x"\n', T, BLOCK)
  assert.deepEqual(markedTables(text, MARK), [T])
  assert.equal(undo(text, { table: T, text: MARK, pad: 1 }), '[mcp_servers.mine]\ncommand = "x"\n')
})

test('读不通、已经有同名、上级写成内联表：抛错，不写', () => {
  const code = (c: string) => (e: unknown) => e instanceof FileError && e.code === c
  for (const bad of ['a = ', 'a = 1\na = 2\n', '[x\n', 'a = "x', '[a]\n[a]\n', 'a = [1, 2', 'a = b', '= 1', 'a = 1 b'])
    assert.throws(() => appendTomlTable(bad, T, BLOCK), code('unreadable'), bad)
  assert.throws(() => appendTomlTable(`[${T}]\nx = 1\n`, T, BLOCK), code('shape'))
  assert.throws(() => appendTomlTable('mcp_servers = { a = { command = "x" } }\n', T, BLOCK), code('shape'))
})
