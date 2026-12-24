/**
 * 自动保护的钩子写进 config.toml 再撤掉（ADR 0115）：用户点过信任、CLI 重排过文件以后，撤完也和没挂载过一样。
 * 「CLI 记信任」的样子照 codex-cli 0.180.0 真的写出来的
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { FileError } from './errors.ts'
import { MOUNT_MARK } from './mark.ts'
import { tomlTrusted, type TomlItemWrite } from './toml-items.ts'
import { parseTomlText } from './toml.ts'
import { putWrite, undoText, writeState, type TextWant, type TextWrite } from './writes.ts'

const F = '/home/u/.codex/config.toml'
const snake = { PreToolUse: 'pre_tool_use', PostToolUse: 'post_tool_use', Stop: 'stop' }
type Event = keyof typeof snake
const hook = (event: Event, dir = '/data'): TextWant => ({
  kind: 'toml-items',
  file: F,
  table: `hooks.${event}`,
  text: `${MOUNT_MARK}\n[[hooks.${event}]]\nmatcher = "Bash"\n\n[[hooks.${event}.hooks]]\ntype = "command"\ncommand = "node \\"${dir}/mount/hook.mjs\\" --agent codex --event x"\ntimeout = 70`,
  trust: { table: 'hooks.state', keys: [`${F}:${snake[event]}:{group}:{hook}`] },
})
const MCP: TextWant = {
  kind: 'toml-table',
  file: F,
  table: 'mcp_servers.panel-tools',
  text: `${MOUNT_MARK}\n[mcp_servers.panel-tools]\ncommand = "node"\n\n[mcp_servers.panel-tools.env]\nA = "1"`,
}
const ALL = [MCP, hook('PreToolUse'), hook('PostToolUse'), hook('Stop')]

function mount(before: string, wants = ALL) {
  let text = before
  const writes: TextWrite[] = []
  for (const w of wants) {
    const r = putWrite(text, w, undefined, { made: [], blank: [] })!
    text = r.text
    writes.push(r.write as TextWrite)
  }
  return { text, writes }
}
const undo = (text: string, writes: TextWrite[], force = false) => undoText(text, writes, { force, created: false })
const items = (ws: TextWrite[]) => ws.filter((w) => w.kind === 'toml-items') as TomlItemWrite[]

const trust = (event: string, group = 0, file = F) =>
  `\n[hooks.state."${file.replaceAll('\\', '\\\\')}:${event}:${group}:0"]\ntrusted_hash = "sha256:${event}${group}"\n`
const MINE = (event: Event, name: string) =>
  `[[hooks.${event}]]\n[[hooks.${event}.hooks]]\ntype = "command"\ncommand = "${name}"\n`

test('信任以后再撤：我们那几条信任和 CLI 顺手写的空表头都不留，用户自己的钩子和信任一个字不动', () => {
  for (const [name, before] of Object.entries({
    平常的: 'model = "x"\n',
    没有结尾换行: 'model = "x"\n[tui]\na = 1',
    空文件: '',
    CRLF: 'model = "x"\r\n\r\n[tui]\r\na = 1\r\n',
  })) {
    const m = mount(before)
    assert.deepEqual(
      m.writes.map((w) => writeState(m.text, w)),
      ['ok', 'ok', 'ok', 'ok'],
      name,
    )
    assert.equal(undo(m.text, m.writes).text, before, `${name}：没点信任就卸下`)
    // 界面设置这类接在后面的，一个字不碰
    const tui = '\n[ui]\nb = 1\n'
    assert.equal(undo(m.text + tui, m.writes).text, before + tui, `${name}：后面接了别的`)
    // CLI 写配置时把整份换成 \n
    const seen = `${m.text.replaceAll('\r\n', '\n')}\n[hooks.state]\n${trust('pre_tool_use')}${trust('post_tool_use')}${trust('stop')}`
    parseTomlText(seen)
    assert.deepEqual(
      items(m.writes).map((w) => [tomlTrusted(m.text, w), tomlTrusted(seen, w)]),
      [
        [false, true],
        [false, true],
        [false, true],
      ],
    )
    assert.equal(undo(seen, m.writes).text, before.replaceAll('\r\n', '\n'), name)
  }

  // 用户自己的 Stop 写在最前面：CLI 把信任插在我们的 PostToolUse 和 Stop 中间，两边的混着排
  const own = `${MINE('Stop', 'mine-stop')}\n${MINE('PreToolUse', 'mine-pre')}`.trimEnd()
  const m = mount(own)
  const at = m.text.indexOf(`\n${MOUNT_MARK}\n[[hooks.Stop]]`)
  const state = `\n[hooks.state]\n${trust('pre_tool_use')}${trust('pre_tool_use', 1)}${trust('post_tool_use')}${trust('stop')}${trust('stop', 1)}`
  const seen = m.text.slice(0, at) + state + m.text.slice(at)
  parseTomlText(seen)
  assert.equal(undo(seen, m.writes).text, `${own}\n\n[hooks.state]\n${trust('pre_tool_use')}${trust('stop')}`)
  // 挂之前就有的信任表，撤空了也留着
  const old = 'a = 1\n\n[hooks.state]\n'
  const again = mount(old)
  assert.equal(undo(again.text + trust('stop'), again.writes).text, old)
})

test('CLI 记的文件可能是真实位置、反斜杠、另一种大小写；用户专门关掉的不再叫他去信任', () => {
  const w = hook('Stop') as Extract<TextWant, { kind: 'toml-items' }>
  const keys = ['C:/Users/u/.codex/config.toml:stop:{group}:{hook}', '/real/config.toml:stop:{group}:{hook}']
  const m = mount('a = 1\n', [{ ...w, trust: { table: 'hooks.state', keys } }])
  for (const file of ['\\\\?\\c:\\Users\\u\\.codex\\config.toml', '/real/config.toml']) {
    const seen = m.text + trust('stop', 0, file)
    assert.equal(tomlTrusted(seen, items(m.writes)[0]), true, file)
    assert.equal(undo(seen, m.writes).text, 'a = 1\n', file)
  }
  const off = `${m.text}\n[hooks.state."/real/config.toml:stop:0:0"]\nenabled = false\n`
  assert.equal(tomlTrusted(off, items(m.writes)[0]), true)
  assert.equal(tomlTrusted(m.text + trust('stop', 0, '/别的/config.toml'), items(m.writes)[0]), false)
})

test('被改过的不撤、信任也留着；行内写法接不上去就不写', () => {
  const m = mount('a = 1\n', [hook('PreToolUse')])
  const edited = m.text.replace('timeout = 70', 'timeout = 5') + trust('pre_tool_use')
  assert.equal(writeState(edited, m.writes[0]), 'changed')
  assert.equal(undo(edited, m.writes).text, edited)
  assert.equal(undo(edited, m.writes, true).text, 'a = 1\n')
  // 没写 [[…]] 的一组会接到我们那一组后面
  assert.equal(writeState(`${m.text}[[hooks.PreToolUse.hooks]]\ncommand = "x"\n`, m.writes[0]), 'changed')
  assert.equal(writeState(`a = 1\n${MINE('PreToolUse', 'x')}`, m.writes[0]), 'missing')

  const inline = (e: unknown) => e instanceof FileError && e.code === 'inline'
  for (const bad of ['hooks = { Stop = [] }\n', '[hooks]\nStop = []\n', '[hooks]\nStop = [{ hooks = [] }]\n'])
    assert.throws(() => mount(bad, [hook('Stop')]), inline, bad)
})
