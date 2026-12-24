#!/usr/bin/env node
// Agent 面板的清理脚本：把面板写进各 Agent 配置里的几处全部撤掉。用法：node unmount-agents.mjs [--dry-run] [--force]
// 由 scripts/gen-unmount.mjs 从 server/mounts/unmount-cli.ts 生成，不要手改
// <define:__TARGETS__>
var define_TARGETS_default = [
  {
    id: 'claude',
    name: 'Claude Code',
    doc: '${CLAUDE_CONFIG_DIR:-~/.claude}/CLAUDE.md',
    pointers: [
      {
        kind: 'plugin-market',
        settings: '${CLAUDE_CONFIG_DIR:-~/.claude}/settings.json',
        marketsKey: 'extraKnownMarketplaces',
        pluginsKey: 'enabledPlugins',
        allowPath: ['permissions', 'allow'],
        allowRule: 'mcp__plugin_{plugin}_{server}',
        known: [
          { file: '${CLAUDE_CONFIG_DIR:-~/.claude}/plugins/known_marketplaces.json', path: ['{market}'] },
          {
            file: '${CLAUDE_CONFIG_DIR:-~/.claude}/plugins/installed_plugins.json',
            path: ['plugins', '{plugin}@{market}'],
          },
        ],
        hooks: {
          'tool.before': { name: 'PreToolUse', matcher: true },
          'tool.after': { name: 'PostToolUse', also: ['PostToolUseFailure'], matcher: true },
          'turn.beforeEnd': { name: 'Stop', matcher: false },
        },
      },
    ],
    store: { file: '${CLAUDE_CONFIG_DIR:-~}/.claude.json', key: 'mcpServers', format: 'json' },
  },
  {
    id: 'codex',
    name: 'Codex',
    doc: '${CODEX_HOME:-~/.codex}/AGENTS.md',
    pointers: [
      { kind: 'skills-link', dir: '~/.agents/skills' },
      {
        kind: 'mcp-entries',
        fields: { default_tools_approval_mode: 'approve', tool_timeout_sec: 120 },
        stdioFields: { env_vars: ['AGENT_PANEL_RUN'] },
      },
      {
        kind: 'hook-tables',
        file: '${CODEX_HOME:-~/.codex}/config.toml',
        table: 'hooks',
        events: {
          'tool.before': { name: 'PreToolUse', matcher: true },
          'tool.after': { name: 'PostToolUse', matcher: true },
          'turn.beforeEnd': { name: 'Stop', matcher: false },
        },
        trust: { table: 'hooks.state', key: '{file}:{event}:{group}:{hook}' },
      },
    ],
    store: { file: '${CODEX_HOME:-~/.codex}/config.toml', key: 'mcp_servers', format: 'toml' },
  },
  {
    id: 'commandcode',
    name: 'Command Code',
    doc: '~/.commandcode/AGENTS.md',
    pointers: [],
    store: { file: '~/.commandcode/mcp.json', key: 'mcpServers', format: 'json' },
  },
  {
    id: 'pi',
    name: 'Pi',
    doc: '${PI_CODING_AGENT_DIR:-~/.pi/agent}/AGENTS.md',
    pointers: [],
    store: { file: '${PI_CODING_AGENT_DIR:-~/.pi/agent}/mcp.json', key: 'mcpServers', format: 'json' },
  },
]

// server/mounts/unmount-cli.ts
import { existsSync } from 'node:fs'
import { chmod, readFile as readFile3, rename, rm as rm2, rmdir as rmdir2, stat, writeFile } from 'node:fs/promises'
import { homedir as homedir2 } from 'node:os'
import path4 from 'node:path'

// shared/external/files.ts
var MOUNT_FILES = {
  bridge: 'bridge.mjs',
  hook: 'hook.mjs',
  /** 钩子程序出错时自己写的几行，只留最近的 */
  hookLog: 'hook.log',
  entry: 'entry.json',
  projects: 'projects.json',
  keys: 'keys',
  tools: 'tools',
  /** tools/<cli>/ 里没认出项目时的那一份；认出来的按项目根的 sha1 前 12 位命名 */
  toolsBase: 'base.json',
  files: 'files',
}

// shared/mounts/name.ts
var MOUNT_NAME = 'agent-panel'

// server/cli/expand-path.ts
import { homedir } from 'node:os'
import path from 'node:path'
function expandPath(dir) {
  const d = dir.replace(/\$\{(\w+)(?::-([^}]*))?\}/g, (_, k, def = '') => process.env[k] || def)
  return d === '~' || d.startsWith('~/') ? path.join(homedir(), d.slice(1)) : path.resolve(d)
}

// server/mounts/edit/errors.ts
var FileError = class extends Error {
  code
  detail
  constructor(code, detail) {
    super(`${code}: ${detail}`)
    this.name = 'FileError'
    this.code = code
    this.detail = detail
  }
}

// server/mounts/edit/json.ts
import { isDeepStrictEqual } from 'node:util'

// shared/mounts/cut.ts
function cutPad(before, pad) {
  if (!pad || !/\n\r?\n$/.test(before)) return before
  let out = before
  for (let i = 0; i < pad; i++) out = out.replace(/\r?\n$/, '')
  return out
}
function cutRange(text, from, to, pad) {
  const before = cutPad(text.slice(0, from), pad)
  const after = text.slice(to)
  const glue = before && after && !before.endsWith('\n') && !/^\r?\n/.test(after)
  return `${before}${glue ? (text.includes('\r\n') ? '\r\n' : '\n') : ''}${after}`
}
var newlineOf = (text) => (/\r?\n/.exec(text)?.[0] === '\r\n' ? '\r\n' : '\n')

// server/mounts/edit/json.ts
function parseJson(text) {
  const body = text.replace(/^\ufeff/, '')
  if (!body.trim()) return {}
  let v
  try {
    v = JSON.parse(body)
  } catch (e) {
    throw new FileError('unreadable', e.message)
  }
  if (!v || typeof v !== 'object' || Array.isArray(v))
    throw new FileError('unreadable', 'the top level is not an object')
  return v
}
function scan(text) {
  let i = text.startsWith('\uFEFF') ? 1 : 0
  const ws = () => {
    while (/\s/.test(text[i] ?? '')) i++
  }
  const str = () => {
    const from = i++
    while (text[i] !== '"') i += text[i] === '\\' ? 2 : 1
    return JSON.parse(text.slice(from, ++i))
  }
  const node = () => {
    const start = i
    const open = text[i]
    if (open === '{' || open === '[') {
      i++
      const items = []
      for (ws(); text[i] !== '}' && text[i] !== ']'; ws()) {
        if (text[i] === ',') {
          i++
          continue
        }
        const from = i
        let key
        if (open === '{') {
          key = str()
          ws()
          i++
          ws()
        }
        const child = node()
        items.push({ start: from, end: child.end, key, node: child })
      }
      return { start, end: ++i, type: open === '{' ? 'object' : 'array', items }
    }
    if (open === '"') str()
    else while (i < text.length && !/[\s,\]}]/.test(text[i])) i++
    return { start, end: i, type: 'value', items: [] }
  }
  ws()
  return node()
}
var childOf = (n, key) => (n.type === 'object' ? n.items.filter((it) => it.key === key).at(-1) : void 0)
function find(root, path5) {
  let n = root
  for (const k of path5) n = n && childOf(n, k)?.node
  return n
}
var at = (root, path5) =>
  path5.reduce((v, k) => (v && typeof v === 'object' && !Array.isArray(v) && Object.hasOwn(v, k) ? v[k] : void 0), root)
var jsonAt = (text, path5) => at(parseJson(text), path5)
var seed = (text) => (text.replace(/^\ufeff/, '').trim() ? void 0 : `{}${newlineOf(text)}`)
function dropItem(text, box, i) {
  const [from, to] =
    box.items.length === 1
      ? [box.start + 1, box.end - 1]
      : i === box.items.length - 1
        ? [box.items[i - 1].end, box.items[i].end]
        : [box.items[i].start, box.items[i + 1].start]
  return text.slice(0, from) + text.slice(to)
}
function tidy(text, path5, trace) {
  const root = scan(text)
  const box = find(root, path5)
  if (!box || box.items.length || box.type === 'value') return text
  const same = (p) => p.length === path5.length && p.every((k, i) => k === path5[i])
  if (path5.length && trace.made.some(same)) {
    const up = path5.slice(0, -1)
    const parent = find(root, up)
    return tidy(dropItem(text, parent, parent.items.indexOf(childOf(parent, path5.at(-1)))), up, trace)
  }
  const was = trace.blank.find((b) => same(b.path))
  if (!was) return text
  return path5.length ? text.slice(0, box.start + 1) + was.text + text.slice(box.end - 1) : was.text
}
function dropJsonKey(text, path5, trace) {
  if (!Object.keys(parseJson(text)).length) return tidyBlank(text, trace)
  const up = path5.slice(0, -1)
  const box = find(scan(text), up)
  const hit = box && childOf(box, path5.at(-1))
  return tidy(hit ? dropItem(text, box, box.items.indexOf(hit)) : text, up, trace)
}
function dropJsonItem(text, path5, value, trace) {
  if (!Object.keys(parseJson(text)).length) return tidyBlank(text, trace)
  const box = find(scan(text), path5)
  const have = jsonAt(text, path5)
  const i = Array.isArray(have) ? have.map((x) => isDeepStrictEqual(x, value)).lastIndexOf(true) : -1
  return tidy(box && i >= 0 ? dropItem(text, box, i) : text, path5, trace)
}
var tidyBlank = (text, trace) => (seed(text) === void 0 ? tidy(text, [], trace) : text)
var jsonEmpty = (text) => !Object.keys(parseJson(text)).length
var jsonBare = (text) =>
  Object.values(parseJson(text)).every((v) => !v || typeof v !== 'object' || !Object.keys(v).length)
function covers(now, written) {
  if (written && typeof written === 'object' && !Array.isArray(written))
    return (
      !!now &&
      typeof now === 'object' &&
      !Array.isArray(now) &&
      Object.entries(written).every(([k, v]) => covers(now[k], v))
    )
  return isDeepStrictEqual(now, written)
}

// server/mounts/edit/link.ts
import { lstat, readdir, readFile, readlink, rm, rmdir, unlink } from 'node:fs/promises'
import path2 from 'node:path'
var COPY_MARK = '.agent-panel-mount'
var norm = (p) => {
  const s = p
    .replace(/^\\\\\?\\/, '')
    .replaceAll('\\', '/')
    .replace(/\/+$/, '')
  return process.platform === 'win32' ? s.toLowerCase() : s
}
var PANEL_TARGET = /\/mount\/[\w-]+\/skills$/
async function linkTarget(file) {
  const st = await lstat(file).catch(() => void 0)
  if (!st) return void 0
  if (st.isSymbolicLink()) return { to: path2.resolve(path2.dirname(file), await readlink(file)), mode: 'link' }
  if (!st.isDirectory()) return void 0
  const mark = await readFile(path2.join(file, COPY_MARK), 'utf8').catch(() => void 0)
  return mark === void 0 ? void 0 : { to: mark.trim(), mode: 'copy' }
}
async function linkState(file, target) {
  if (!(await lstat(file).catch(() => void 0))) return 'none'
  const now = await linkTarget(file)
  if (!now) return 'other'
  if (norm(now.to) === norm(target)) return 'ok'
  return PANEL_TARGET.test(norm(now.to)) ? 'panel' : 'other'
}
async function removeLink(file) {
  const st = await lstat(file).catch(() => void 0)
  if (!st) return
  if (st.isSymbolicLink()) return unlink(file).catch(() => rmdir(file))
  if ((await linkTarget(file))?.mode !== 'copy') return
  const gone = (f) => rm(f, { recursive: true, force: true, maxRetries: 5 })
  for (const name of await readdir(file)) if (name !== COPY_MARK) await gone(path2.join(file, name))
  await gone(file)
}

// server/mounts/edit/read.ts
import { realpathSync } from 'node:fs'
import { lstat as lstat2, readFile as readFile2, readlink as readlink2, realpath } from 'node:fs/promises'
import path3 from 'node:path'
var isMissing = (e) => ['ENOENT', 'ENOTDIR'].includes(e.code ?? '')
async function readRaw(file) {
  let buf
  try {
    buf = await readFile2(file)
  } catch (e) {
    if (isMissing(e)) return void 0
    throw new FileError('unreadable', e.message)
  }
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf)
  } catch {
    throw new FileError('unreadable', 'not UTF-8')
  }
}
function namesOf(file) {
  try {
    const real = `${realpathSync.native(path3.dirname(file))}/${path3.basename(file)}`.replaceAll('\\', '/')
    return real === file ? [file] : [file, real]
  } catch {
    return [file]
  }
}
async function realPlace(file) {
  try {
    return await realpath(file)
  } catch {
    const st = await lstat2(file).catch(() => void 0)
    return st?.isSymbolicLink() ? path3.resolve(path3.dirname(file), await readlink2(file)) : file
  }
}

// shared/mounts/block.ts
var BLOCK = /<!-- agent-panel:start[^\n]*-->(?:(?!<!-- agent-panel:start)[\s\S])*?<!-- agent-panel:end -->/
var findMountBlock = (text) => BLOCK.exec(text)?.[0]
function cutMountBlock(text, pad = 1) {
  const m = BLOCK.exec(text)
  if (!m) return text
  const end = m.index + m[0].length
  return cutRange(text, m.index, end + (/^\r?\n/.exec(text.slice(end))?.[0].length ?? 0), pad)
}

// shared/mcp-library/plugin-entry.ts
var PLUGIN_ENTRY_ENV = 'AGENT_PANEL_PLUGIN_ENTRY'

// server/mounts/edit/mark.ts
var MOUNT_MARK = '# agent-panel:mount 由 Agent 面板的「挂载到 Agent」写入，卸下时删除，不要手改这一段'

// server/mounts/edit/toml.ts
import { isDeepStrictEqual as isDeepStrictEqual2 } from 'node:util'
var isTable = (v) => !!v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Bare)
var Bare = class {
  raw
  constructor(raw) {
    this.raw = raw
  }
}
var ESC = { b: '\b', t: '	', n: '\n', f: '\f', r: '\r', e: '\x1B', '"': '"', '\\': '\\' }
var NUMBER = /^[+-]?(?:0x[\da-f_]+|0o[0-7_]+|0b[01_]+|(?:\d[\d_]*)(?:\.\d[\d_]*)?(?:e[+-]?\d[\d_]*)?|inf|nan)$/i
var DATE =
  /^\d{4}-\d\d-\d\d(?:[Tt ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:[Zz]|[+-]\d\d:\d\d)?)?|^\d\d:\d\d(?::\d\d(?:\.\d+)?)?/
var Reader = class {
  i
  text
  comments = []
  /** 内联表、写在等号后面的数组写完就封口，不能再从外面往里加：接上去的话整份配置读不通，CLI 起不来 */
  sealed = /* @__PURE__ */ new WeakSet()
  constructor(text) {
    this.text = text
    this.i = text.startsWith('\uFEFF') ? 1 : 0
  }
  /** 报错原文用英文，和 JSON.parse 的一样：两种都作为「哪里错」原样显示 */
  fail(why) {
    const line = this.text.slice(0, this.i).split('\n').length
    throw new FileError('unreadable', `${why} (line ${line})`)
  }
  spaces() {
    while (this.text[this.i] === ' ' || this.text[this.i] === '	') this.i++
  }
  comment() {
    if (this.text[this.i] !== '#') return
    const end = this.text.indexOf('\n', this.i)
    const to = end < 0 ? this.text.length : end
    this.comments.push({ from: this.i, text: this.text.slice(this.i, to).trimEnd() })
    this.i = to
  }
  /** 空白、换行、注释都跳过（数组里、两条之间） */
  blank() {
    for (;;) {
      while (/\s/.test(this.text[this.i] ?? '')) this.i++
      if (this.text[this.i] !== '#') return
      this.comment()
    }
  }
  /** 一条写完之后这一行不能再有别的 */
  endOfLine() {
    this.spaces()
    this.comment()
    if (this.text.startsWith('\r\n', this.i)) this.i += 2
    else if (this.text[this.i] === '\n') this.i++
    else if (this.i < this.text.length) this.fail('unexpected text after the value')
  }
  string() {
    const q = this.text[this.i]
    const long = this.text.startsWith(q.repeat(3), this.i)
    this.i += long ? 3 : 1
    if (long) this.i += /^\r?\n/.exec(this.text.slice(this.i, this.i + 2))?.[0].length ?? 0
    let out = ''
    for (;;) {
      const c = this.text[this.i]
      if (c === void 0 || (!long && c === '\n')) this.fail('unterminated string')
      if (c === q && (!long || this.text.startsWith(q.repeat(3), this.i))) {
        if (long)
          while (this.text[this.i + 3] === q) {
            out += q
            this.i++
          }
        this.i += long ? 3 : 1
        return out
      }
      if (c === '\\' && q === '"') out += this.escape(long)
      else {
        out += c
        this.i++
      }
    }
  }
  escape(long) {
    const c = this.text[this.i + 1]
    const hex = c === 'u' ? 4 : c === 'U' ? 8 : c === 'x' ? 2 : 0
    if (hex) {
      const code = this.text.slice(this.i + 2, this.i + 2 + hex)
      const n = Number.parseInt(code, 16)
      if (!new RegExp(`^[\\da-fA-F]{${hex}}$`).test(code) || n > 1114111) this.fail(`invalid escape \\${c}${code}`)
      this.i += 2 + hex
      return String.fromCodePoint(n)
    }
    if (c in ESC) {
      this.i += 2
      return ESC[c]
    }
    const skip = long ? /^\\[ \t]*\r?\n\s*/.exec(this.text.slice(this.i))?.[0].length : void 0
    if (!skip) this.fail(`invalid escape \\${c ?? ''}`)
    this.i += skip
    return ''
  }
  key() {
    const out = []
    for (;;) {
      this.spaces()
      const c = this.text[this.i]
      if (c === '"' || c === "'") out.push(this.string())
      else {
        const bare = /^[\w-]+/.exec(this.text.slice(this.i, this.i + 200))?.[0]
        if (!bare) this.fail('expected a key')
        out.push(bare)
        this.i += bare.length
      }
      this.spaces()
      if (this.text[this.i] !== '.') return out
      this.i++
    }
  }
  value() {
    const c = this.text[this.i]
    if (c === '"' || c === "'") return this.string()
    if (c === '[') return this.list()
    if (c === '{') return this.inline()
    const rest = this.text.slice(this.i, this.i + 80)
    const raw = DATE.exec(rest)?.[0] ?? /^[^\s,\]}#]+/.exec(rest)?.[0] ?? ''
    this.i += raw.length
    if (raw === 'true' || raw === 'false') return raw === 'true'
    if (DATE.test(raw)) return new Bare(raw)
    if (!NUMBER.test(raw)) this.fail('invalid value')
    const plain = raw.replaceAll('_', '')
    return /^[+-]?(inf|nan)$/i.test(plain) ? new Bare(plain) : Number(plain)
  }
  list() {
    const out = []
    this.i++
    for (;;) {
      this.blank()
      if (this.text[this.i] === ']') break
      if (this.i >= this.text.length) this.fail('unterminated array')
      out.push(this.value())
      this.blank()
      if (this.text[this.i] === ',') this.i++
      else if (this.text[this.i] !== ']') this.fail('expected , or ] in the array')
    }
    this.i++
    this.sealed.add(out)
    return out
  }
  inline() {
    const out = {}
    this.i++
    for (;;) {
      this.blank()
      if (this.text[this.i] === '}') break
      if (this.i >= this.text.length) this.fail('unterminated inline table')
      const key = this.key()
      if (this.text[this.i] !== '=') this.fail('expected = after the key')
      this.i++
      this.spaces()
      this.assign(out, key, this.value())
      this.blank()
      if (this.text[this.i] === ',') this.i++
      else if (this.text[this.i] !== '}') this.fail('expected , or } in the inline table')
    }
    this.i++
    this.sealed.add(out)
    return out
  }
  /** 走到某一层（没有就建）；走到数组表时进最后一项 */
  down(root, key) {
    let t = root
    for (const k of key) {
      if (!Object.hasOwn(t, k)) t[k] = {}
      const next = Array.isArray(t[k]) ? t[k].at(-1) : t[k]
      if (!isTable(next) || this.sealed.has(next)) this.fail(`${key.join('.')} is already defined as another value`)
      t = next
    }
    return t
  }
  assign(root, key, value) {
    const t = this.down(root, key.slice(0, -1))
    if (Object.hasOwn(t, key.at(-1))) this.fail(`duplicate key ${key.join('.')}`)
    t[key.at(-1)] = value
  }
}
function read(text) {
  const r = new Reader(text)
  const root = {}
  const list = []
  const seen = /* @__PURE__ */ new Set()
  let header = []
  let current = root
  for (;;) {
    r.blank()
    if (r.i >= text.length) return { root, list, comments: r.comments }
    const from = text.lastIndexOf('\n', r.i - 1) + 1
    if (text[r.i] === '[') {
      const many = text[r.i + 1] === '['
      r.i += many ? 2 : 1
      const key2 = r.key()
      if (!text.startsWith(many ? ']]' : ']', r.i)) r.fail('unterminated table header')
      r.i += many ? 2 : 1
      r.endOfLine()
      if (many) {
        const up = r.down(root, key2.slice(0, -1))
        const last = key2.at(-1)
        if (Object.hasOwn(up, last) && (!Array.isArray(up[last]) || r.sealed.has(up[last])))
          r.fail(`${key2.join('.')} is already defined as another value`)
        ;(up[last] ??= []).push({})
        for (const s of seen) if (s.startsWith(`${JSON.stringify(key2).slice(0, -1)},`)) seen.delete(s)
      } else {
        const id = JSON.stringify(key2)
        if (seen.has(id)) r.fail(`duplicate table [${key2.join('.')}]`)
        seen.add(id)
      }
      header = key2
      current = r.down(root, key2)
      list.push({ kind: many ? 'array' : 'table', key: key2, from, to: r.i, header })
      continue
    }
    const key = r.key()
    if (text[r.i] !== '=') r.fail('expected = after the key')
    r.i++
    r.spaces()
    const value = r.value()
    r.assign(current, key, value)
    r.endOfLine()
    list.push({ kind: 'kv', key, value, from, to: r.i, header })
  }
}
var parseTomlText = (text) => read(text).root
function tablePath(name) {
  const r = new Reader(name)
  const out = r.key()
  if (r.i < name.length) r.fail(`invalid table name ${name}`)
  return out
}
var pick = (root, path5) => path5.reduce((v, k) => (isTable(v) && Object.hasOwn(v, k) ? v[k] : void 0), root)
var tomlAt = (text, table) => pick(parseTomlText(text), tablePath(table))
var under = (key, path5) => path5.every((k, i) => key[i] === k)
function ranges(text, w) {
  const path5 = tablePath(w.table)
  const doc = read(text)
  const ours = doc.list.filter((s) => under(s.header, path5))
  const body = onFile(w.text, text)
  const at2 = text.startsWith(body)
    ? 0
    : text.indexOf(`
${body}`) + 1
  const end = at2 + body.length
  const found = at2 > 0 || text.startsWith(body)
  if (found && ours.length && ours.every((s) => s.from >= at2 && s.to <= end)) return [{ from: at2, to: end }]
  const out = []
  for (const s of ours) {
    const last = out.at(-1)
    if (last && !doc.list.some((x) => x.from >= last.to && x.to <= s.from)) last.to = s.to
    else out.push({ from: s.from, to: s.to })
  }
  return withMark(text, out, markOf(w.text))
}
function withMark(text, spans, mark) {
  for (const r of spans) {
    const above = lineAbove(text, r.from)
    if (mark && r.from > 0 && text.slice(above, r.from).trimEnd() === mark) r.from = above
  }
  return spans
}
var onFile = (block, text) => block.replace(/\r?\n/g, newlineOf(text))
var lineAbove = (text, from) => {
  const at2 = text.lastIndexOf('\n', from - 2) + 1
  return at2 === 0 && text.startsWith('\uFEFF') ? 1 : at2
}
function markedTables(text, mark) {
  return read(text)
    .list.filter((s) => s.kind === 'table')
    .filter((s) => text.slice(lineAbove(text, s.from), s.from).trimEnd() === mark)
    .map((s) => /^\s*\[(.*?)\]\s*(?:#.*)?$/.exec(text.slice(s.from, s.to).trimEnd())?.[1].trim() ?? '')
    .filter(Boolean)
}
var markOf = (block) => /^#[^\r\n]*/.exec(block)?.[0].trimEnd() ?? ''
function tomlTableState(text, w) {
  const now = tomlAt(text, w.table)
  if (now === void 0) return 'missing'
  if (!isDeepStrictEqual2(now, tomlAt(w.text, w.table))) return 'changed'
  const spans = ranges(text, w)
  if (!spans.length) return 'changed'
  return addedNotes(text, spans, w.text) ? 'changed' : 'ok'
}
function addedNotes(text, spans, block) {
  const own = new Set(read(block).comments.map((c) => c.text))
  return read(text).comments.some((c) => !own.has(c.text) && spans.some((r) => c.from >= r.from && c.from < r.to))
}
function removeTomlTable(text, w, rest = []) {
  const spans = ranges(text, w)
  if (!spans.length) return tomlAt(text, w.table) === void 0 ? text : void 0
  return cutSpans(text, spans, w, rest)
}
function cutSpans(text, spans, w, rest) {
  const last = spans.at(-1)
  for (const r of spans.length === 1 ? rest : []) {
    const gap = newlineOf(text).repeat(r.pad)
    if (!text.startsWith(gap + onFile(r.text, text), last.to)) continue
    r.pad = w.pad
    return text.slice(0, last.from) + text.slice(last.to + gap.length)
  }
  return spans.reduceRight((t, r, i) => cutRange(t, r.from, r.to, i ? 0 : w.pad), text)
}

// server/mounts/edit/toml-items.ts
import { isDeepStrictEqual as isDeepStrictEqual3 } from 'node:util'
function itemsOf(text, table) {
  const path5 = tablePath(table)
  const { root, list } = read(text)
  const values = pick(root, path5)
  const out = []
  list.forEach((s, i) => {
    if (s.kind === 'array' && isDeepStrictEqual3(s.key, path5)) {
      out.push({ at: out.length, value: values[out.length], spans: [{ from: s.from, to: s.to }] })
      return
    }
    const last = out.at(-1)?.spans
    if (!last || !under(s.header, path5)) return
    if (last.at(-1).to >= list[i - 1].to) last.at(-1).to = s.to
    else last.push({ from: s.from, to: s.to })
  })
  return out
}
function commandsOf(value) {
  const hooks = value?.hooks
  return (Array.isArray(hooks) ? hooks : []).flatMap((h) => (typeof h?.command === 'string' ? [h.command] : []))
}
var mine = (w) => tomlAt(w.text, w.table)[0]
function find2(text, w) {
  const items = itemsOf(text, w.table)
  const want = mine(w)
  const same = items.find((x) => isDeepStrictEqual3(x.value, want))
  if (same) return { ...same, same: true }
  const mark = markOf(w.text)
  const commands = commandsOf(want)
  const near =
    items.find((x) => commandsOf(x.value).some((c) => commands.includes(c))) ??
    items.find((x) => mark && text.slice(lineAbove(text, x.spans[0].from), x.spans[0].from).trimEnd() === mark)
  return near && { ...near, same: false }
}
var spansOf = (text, w, x) =>
  withMark(
    text,
    x.spans.map((s) => ({ ...s })),
    markOf(w.text),
  )
function tomlItemState(text, w) {
  const own = find2(text, w)
  if (own) return own.same && !addedNotes(text, spansOf(text, w, own), w.text) ? 'ok' : 'changed'
  const now = tomlAt(text, w.table)
  return Array.isArray(now) && now.some((v) => isDeepStrictEqual3(v, mine(w))) ? 'changed' : 'missing'
}
function removeTomlItem(text, w, rest = []) {
  const own = find2(text, w)
  if (!own) return tomlItemState(text, w) === 'missing' ? text : void 0
  const spans = spansOf(text, w, own)
  const next = read(text).list.find((s) => s.from >= spans.at(-1).to)
  const state = w.trust && tablePath(w.trust.table)
  const pad = next && state && under(next.key, state) ? Math.min(w.pad, 1) : w.pad
  return cutSpans(text, spans, { ...w, pad }, rest)
}
function tomlItemsLike(text, table, mark, match) {
  return itemsOf(text, table)
    .filter((x) => commandsOf(x.value).some(match))
    .map((x) =>
      withMark(text, x.spans, mark)
        .map((s) => text.slice(s.from, s.to))
        .join(''),
    )
}
function plainKey(key) {
  const p = key.replaceAll('\\', '/').replace(/^\/\/\?\//, '')
  return /^[a-z]:\//i.test(p) ? p.toLowerCase() : key
}
function trustKeys(text, w) {
  const own = w.trust && find2(text, w)
  if (!own) return []
  const all = Object.keys(tomlAt(text, w.trust.table) ?? {})
  const hooks = own.value.hooks
  return (Array.isArray(hooks) ? hooks : []).map((_, i) => {
    const want = w.trust.keys.map((k) =>
      plainKey(k.replaceAll('{group}', () => `${own.at}`).replaceAll('{hook}', () => `${i}`)),
    )
    return all.find((k) => want.includes(plainKey(k)))
  })
}
function cutPath(text, path5) {
  const ours = read(text).list.filter((s) => under(s.kind === 'kv' ? [...s.header, ...s.key] : s.key, path5))
  return ours.reduceRight((t, s) => cutRange(t, s.from, s.to, s.kind === 'kv' ? 0 : 1), text)
}
function dropTomlTrust(text, ws) {
  const gone = ws.flatMap((w) =>
    trustKeys(text, w).flatMap((k) => (k === void 0 ? [] : [[...tablePath(w.trust.table), k]])),
  )
  if (!gone.length) return text
  const out = gone.reduce(cutPath, text)
  const { trust } = ws.find((w) => w.trust)
  const left = tomlAt(out, trust.table)
  const empty = !!left && typeof left === 'object' && !Object.keys(left).length
  return empty && !ws.some((w) => w.trust?.had) ? cutPath(out, tablePath(trust.table)) : out
}

// server/mounts/edit/writes.ts
import { createHash } from 'node:crypto'
import { isDeepStrictEqual as isDeepStrictEqual4 } from 'node:util'
function placeOf(w) {
  const at2 =
    w.kind === 'json-key'
      ? w.path
      : w.kind === 'json-item'
        ? [...w.path, JSON.stringify(w.value)]
        : w.kind === 'toml-table' || w.kind === 'toml-items'
          ? [w.table]
          : []
  return JSON.stringify([w.kind, w.file, ...at2])
}
var blockHash = (block) => createHash('sha256').update(block.replaceAll('\r\n', '\n')).digest('hex')
function checkText(kind, text) {
  if (kind === 'toml-table' || kind === 'toml-items') parseTomlText(text)
  else if (kind !== 'doc') parseJson(text)
}
var nothingLeft = (kind, text) =>
  kind === 'json-key' || kind === 'json-item' ? jsonEmpty(text) : !text.replace(/^\ufeff/, '').trim()
function writeState(text, w) {
  switch (w.kind) {
    case 'doc': {
      const now = findMountBlock(text)
      return now === void 0 ? 'missing' : blockHash(now) === w.hash ? 'ok' : 'changed'
    }
    case 'json-key': {
      const now = jsonAt(text, w.path)
      return now === void 0 ? 'missing' : covers(now, w.value) ? 'ok' : 'changed'
    }
    case 'json-item': {
      const now = jsonAt(text, w.path)
      return Array.isArray(now) && now.some((x) => isDeepStrictEqual4(x, w.value)) ? 'ok' : 'missing'
    }
    case 'toml-table':
      return tomlTableState(text, w)
    case 'toml-items':
      return tomlItemState(text, w)
  }
}
function traceOf(writes) {
  const out = { made: [], blank: [] }
  for (const w of writes) if (w.kind === 'json-key' || w.kind === 'json-item') addTrace(out, w)
  return out
}
function addTrace(to, more) {
  for (const p of more.made) if (!to.made.some((x) => isDeepStrictEqual4(x, p))) to.made.push(p)
  for (const b of more.blank) if (!to.blank.some((x) => isDeepStrictEqual4(x.path, b.path))) to.blank.push(b)
}
function dropWrite(text, w, trace = traceOf([w]), rest = []) {
  const near = rest.filter((x) => x.kind === 'toml-table' || x.kind === 'toml-items')
  switch (w.kind) {
    case 'doc':
      return cutMountBlock(text, w.pad)
    case 'json-key':
      return dropJsonKey(text, w.path, trace)
    case 'json-item':
      return dropJsonItem(text, w.path, w.value, trace)
    case 'toml-table':
      return removeTomlTable(text, w, near)
    case 'toml-items':
      return removeTomlItem(text, w, near)
  }
}
var dropTrust = (text, going) => {
  const items = going.filter((w) => w.kind === 'toml-items')
  return items.length ? dropTomlTrust(text, items) : text
}
function undoText(was, mine2, o) {
  const copies = structuredClone(mine2)
  const trace = o.trace ?? traceOf(copies)
  const left = []
  const rest = new Set(copies)
  const stays = (at2, w) => !o.force && writeState(at2, w) === 'changed'
  let text = dropTrust(
    was,
    copies.filter((w) => !stays(was, w)),
  )
  for (const w of copies) {
    rest.delete(w)
    const keep = stays(text, w)
    const next = keep ? void 0 : dropWrite(text, w, trace, [...rest])
    if (next === void 0) left.push(w)
    else text = next
  }
  return { text: o.created && nothingLeft(mine2[0].kind, text) ? void 0 : text, left }
}
function undoEcho(was, path5, created) {
  const next = dropJsonKey(was, path5, { made: [], blank: [] })
  return created && jsonBare(next) ? void 0 : next
}
function mentions(v, dirs) {
  if (typeof v === 'string') return dirs.includes(v.replaceAll('\\', '/').replace(/\/+$/, ''))
  return !!v && typeof v === 'object' && Object.values(v).some((x) => mentions(x, dirs))
}

// server/mounts/edit/strays.ts
var PLUGIN_ID = `${MOUNT_NAME}@${MOUNT_NAME}`
var fillMarket = (s, server = '') =>
  s
    .replaceAll('{plugin}', MOUNT_NAME)
    .replaceAll('{market}', MOUNT_NAME)
    .replaceAll('{server}', () => server)
function marketDir(value) {
  const dir = value?.source?.path
  return typeof dir === 'string' ? dir : void 0
}
var taggedEntry = (v) => !!v?.env?.[PLUGIN_ENTRY_ENV]
function docStrays(text, file, style) {
  const block = findMountBlock(text)
  return block === void 0 ? [] : [{ kind: 'doc', file, hash: blockHash(block), style }]
}
function marketStrays(text, file, p) {
  const at2 = (path5) => {
    try {
      return jsonAt(text, path5)
    } catch {
      return void 0
    }
  }
  const [head, tail] = fillMarket(p.allowRule, '\n').split('\n')
  const allow = at2(p.allowPath)
  const rules = (Array.isArray(allow) ? allow : []).filter(
    (x) => typeof x === 'string' && x.length > head.length && x.startsWith(head) && x.endsWith(tail),
  )
  const keys = [
    [p.marketsKey, MOUNT_NAME],
    [p.pluginsKey, PLUGIN_ID],
  ]
  return [
    ...keys.flatMap((path5) => {
      const value = at2(path5)
      return value === void 0 ? [] : [{ kind: 'json-key', file, path: path5, value, made: [[path5[0]]], blank: [] }]
    }),
    ...rules.map((value) => {
      const made = p.allowPath.map((_, i) => p.allowPath.slice(0, i + 1))
      return { kind: 'json-item', file, path: p.allowPath, value, made, blank: [] }
    }),
  ]
}
function entryStrays(text, file, s) {
  try {
    if (s.format === 'toml')
      return markedTables(text, MOUNT_MARK)
        .filter((t) => tablePath(t)[0] === s.key)
        .map((table) => ({ kind: 'toml-table', file, table, text: MOUNT_MARK, pad: 1 }))
    const all = jsonAt(text, [s.key]) ?? {}
    return Object.entries(all).flatMap(([name, value]) =>
      taggedEntry(value) ? [{ kind: 'json-key', file, path: [s.key, name], value, made: [[s.key]], blank: [] }] : [],
    )
  } catch {
    return []
  }
}
var nativeEvents = (e) => [e.name, ...(e.also ?? [])]
function trustOf(p, event, files) {
  if (!p.trust) return {}
  const { table, key } = p.trust
  const snake = event.replace(/(?<=[a-z])(?=[A-Z])/g, '_').toLowerCase()
  const keys = files.map((f) => key.replaceAll('{file}', () => f).replaceAll('{event}', snake))
  return { trust: { table, keys } }
}
var ourHook = (command) => command.includes(`/mount/${MOUNT_FILES.hook}" --agent `)
function hookStrays(text, files, p) {
  try {
    return Object.values(p.events)
      .flatMap(nativeEvents)
      .flatMap((event) => {
        const table = `${p.table}.${event}`
        return tomlItemsLike(text, table, MOUNT_MARK, ourHook).map((body) => ({
          kind: 'toml-items',
          file: files[0],
          table,
          text: body,
          pad: 1,
          ...trustOf(p, event, files),
        }))
      })
  } catch {
    return []
  }
}

// server/mounts/unmount-cli.ts
var en = /^en/i.test(process.env.LC_ALL || process.env.LANG || Intl.DateTimeFormat().resolvedOptions().locale)
var say = (zh, english) => console.log(en ? english : zh)
var slash = (p) => p.replaceAll('\\', '/')
var place = (t) => slash(expandPath(t))
function options(argv) {
  const value = (name) => {
    const i = argv.indexOf(name)
    return i >= 0 ? argv[i + 1] : void 0
  }
  const known = ['--data', '--agent', '--force', '--dry-run']
  const bad = argv.find((a, i) => !known.includes(a) && !['--data', '--agent'].includes(argv[i - 1] ?? ''))
  if (bad) {
    say(
      [
        '把 Agent 面板写进各 Agent（Claude Code、Codex……）配置里的几处全部撤掉。先关掉面板再用。',
        '  --dry-run      只列出会改哪些文件，不动',
        '  --force        你自己改过的那几处也一起撤',
        '  --agent <id>   只撤一个，例如 claude、codex',
        '  --data <目录>  面板的数据目录，默认按脚本所在位置找，再找 ~/.agent-panel',
      ].join('\n'),
      [
        'Remove everything Agent Panel wrote into the config of your agents (Claude Code, Codex, ...). Quit the panel first.',
        '  --dry-run      only list the files that would change',
        '  --force        also remove the places you edited yourself',
        '  --agent <id>   only one agent, e.g. claude or codex',
        '  --data <dir>   data folder of the panel. Default: next to this script, then ~/.agent-panel',
      ].join('\n'),
    )
    process.exitCode = ['--help', '-h'].includes(bad) ? 0 : 1
    return void 0
  }
  const here = path4.dirname(path4.resolve(process.argv[1] ?? '.'))
  const beside = path4.basename(here) === 'mount' ? path4.dirname(here) : void 0
  return {
    data: path4.resolve(
      value('--data') ?? beside ?? process.env.AGENT_PANEL_DATA ?? path4.join(homedir2(), '.agent-panel'),
    ),
    force: argv.includes('--force'),
    dry: argv.includes('--dry-run'),
    ...(value('--agent') && { only: value('--agent') }),
  }
}
async function put(file, text, mode) {
  const real = await realPlace(file)
  const keep = mode ?? (await stat(real)).mode & 511
  const tmp = `${real}.${process.pid}.tmp`
  try {
    await writeFile(tmp, text, { mode: keep })
    if (process.platform !== 'win32') await chmod(tmp, keep)
    await rename(tmp, real)
  } catch (e) {
    await rm2(tmp, { force: true })
    throw e
  }
}
async function change(o, file, was, next) {
  if (next === was) return
  if (next === void 0)
    say(`  删除 ${file}（面板新建的，已经空了）`, `  delete ${file} (created by the panel, now empty)`)
  else say(`  改回 ${file}`, `  restore ${file}`)
  if (o.dry) return
  if (next === void 0) await rm2(await realPlace(file), { force: true })
  else await put(file, next)
}
var isLink = (w) => w.kind === 'link'
async function undoTexts(o, m, force) {
  const left = []
  const texts = m.writes.filter((w) => !isLink(w))
  for (const file of new Set(texts.map((w) => w.file))) {
    const mine2 = texts.filter((w) => w.file === file)
    try {
      const was = await readRaw(file)
      if (was === void 0) continue
      checkText(mine2[0].kind, was)
      const r = undoText(was, mine2, { force, created: m.created.includes(file) })
      await change(o, file, was, r.text)
      left.push(...r.left)
      if (r.left.length)
        say(`  没动 ${file} 里被改过的 ${r.left.length} 处`, `  kept ${r.left.length} edited place(s) in ${file}`)
    } catch (e) {
      const why = e instanceof FileError ? e.detail : e.message
      say(`  没能处理 ${file}：${why}`, `  could not handle ${file}: ${why}`)
      left.push(...mine2)
    }
  }
  return left
}
async function undoLinks(o, m) {
  for (const w of m.writes.filter(isLink)) {
    const now = await linkState(w.file, w.target)
    if (now !== 'ok') continue
    say(`  删除 ${w.file}（指到 ${w.target}）`, `  delete ${w.file} (points to ${w.target})`)
    if (!o.dry) await removeLink(w.file)
  }
}
async function undoEchoes(o, target, m) {
  const dirs = m.writes.flatMap((w) => (w.kind === 'json-key' ? (marketDir(w.value) ?? []) : []))
  if (!dirs.length) return
  for (const p of target.pointers) {
    if (p.kind !== 'plugin-market') continue
    let ours = true
    for (const [i, k] of p.known.entries()) {
      const file = place(k.file)
      const at2 = k.path.map((x) => fillMarket(x))
      try {
        const was = await readRaw(file)
        const now = was === void 0 ? void 0 : jsonAt(was, at2)
        if (!i) ours = now === void 0 || mentions(now, dirs)
        if (was !== void 0 && ours) await change(o, file, was, undoEcho(was, at2, m.created.includes(file)))
      } catch {
        continue
      }
    }
  }
}
async function straysOf(target) {
  const read2 = async (file) => (await readRaw(file).catch(() => void 0)) ?? ''
  const doc = place(target.doc)
  const out = docStrays(await read2(doc), doc, 'pointer')
  for (const p of target.pointers) {
    if (p.kind === 'plugin-market') {
      const file = place(p.settings)
      out.push(...marketStrays(await read2(file), file, p))
    } else if (p.kind === 'skills-link') {
      const file = `${place(p.dir)}/${MOUNT_NAME}`
      const now = await linkTarget(file)
      if (now && (await linkState(file, '')) === 'panel')
        out.push({ kind: 'link', file, target: slash(now.to), mode: now.mode })
    } else if (p.kind === 'mcp-entries' && target.store) {
      const file = place(target.store.file)
      out.push(...entryStrays(await read2(file), file, target.store))
    } else if (p.kind === 'hook-tables') {
      const file = place(p.file)
      out.push(...hookStrays(await read2(file), namesOf(file), p))
    }
  }
  return out
}
async function dropAccess(o, cli) {
  const { keys, tools } = MOUNT_FILES
  for (const f of [`${keys}/${cli}.json`, `${tools}/${cli}`])
    await rm2(path4.join(o.data, 'mount', f), { recursive: true, force: true })
}
function mountsOf(raw) {
  if (!raw || typeof raw !== 'object') return void 0
  const v = raw
  if (v.version === 2)
    return Object.fromEntries(
      Object.entries(v.agents ?? {}).map(([cli, m]) => [
        cli,
        { ...m, writes: m.writes ?? [], created: m.created ?? [] },
      ]),
    )
  const old = Object.entries(v).filter(([, r]) => typeof r?.hash === 'string')
  return Object.fromEntries(
    old.map(([cli, r]) => {
      const { file, hash, style, pad } = r
      return [cli, { writes: [{ kind: 'doc', file, hash, style, pad }], created: [file] }]
    }),
  )
}
async function main() {
  const o = options(process.argv.slice(2))
  if (!o) return
  const file = path4.join(o.data, 'config/agent-mounts.json')
  let raw
  try {
    raw = JSON.parse(await readFile3(file, 'utf8'))
  } catch {
    raw = void 0
  }
  const ledger = mountsOf(raw)
  if (ledger) say(`按账本撤：${file}`, `Using the record in ${file}`)
  else
    say(
      `没有找到账本（${file}），按面板的标记在各 Agent 的配置里找`,
      `No record found (${file}), looking for the marks of the panel in each agent's config`,
    )
  const next = {}
  let kept = 0
  let done = 0
  let others = 0
  for (const target of define_TARGETS_default) {
    const had = ledger?.[target.id]
    if (o.only && o.only !== target.id) {
      if (had) next[target.id] = had
      continue
    }
    const todo = had ? [had] : []
    let still = false
    for (let i = 0; i < 2; i++) {
      const m = i ? (ledger && !o.force ? void 0 : { writes: await straysOf(target), created: [] }) : todo[0]
      if (!m?.writes.length || (i && had && o.dry)) continue
      say(`${target.name}：`, `${target.name}:`)
      const left = await undoTexts(o, m, o.force || i > 0)
      await undoLinks(o, m)
      if (!left.some((w) => w.kind === 'json-key')) await undoEchoes(o, target, m)
      const dirs = m.created.filter((f) => f.endsWith('/')).sort((a, b) => b.length - a.length)
      if (!o.dry) for (const d of dirs) await rmdir2(d).catch(() => {})
      still ||= left.some((w) => w.kind !== 'doc' && w.kind !== 'link')
      kept += left.length
      done += m.writes.length - left.length
      if (left.length && !i) next[target.id] = { ...had, writes: left, clients: {}, leaving: true }
    }
    if (!o.dry && !still) await dropAccess(o, target.id)
    if (!ledger || o.force) continue
    const known = new Set((had?.writes ?? []).map(placeOf))
    others += (await straysOf(target)).filter((w) => !known.has(placeOf(w))).length
  }
  if (!o.dry && !kept && !o.only) await rm2(path4.join(o.data, 'mount', MOUNT_FILES.entry), { force: true })
  if (ledger && !o.dry && existsSync(file))
    await put(
      file,
      `${JSON.stringify({ version: 2, agents: next }, null, 2)}
`,
      384,
    )
  if (others) {
    say(
      `另外有 ${others} 处带着面板的标记、但不在这份账本里（账本丢过，或者是另一个数据目录挂的）：加 --force 一起撤。`,
      `${others} more place(s) carry the marks of the panel but are not in this record (the record was lost, or another data folder wrote them). Use --force to remove them too.`,
    )
    process.exitCode = 2
  }
  if (!done && !kept && others) return
  if (!done && !kept) say('没有面板写的内容，什么都不用做。', 'Nothing written by the panel was found.')
  else if (o.dry) say(`会撤掉 ${done} 处。`, `Would remove ${done} place(s).`)
  else
    say(
      `撤掉了 ${done} 处。新开的会话就不再带面板的内容。`,
      `Removed ${done} place(s). New sessions no longer load anything from the panel.`,
    )
  if (kept) {
    say(
      `还有 ${kept} 处没动：你改过，或者文件读不通。改过的加 --force 一起撤；读不通的先修好再跑一次。`,
      `${kept} place(s) were kept: you edited them, or the file could not be read. Use --force to remove edited ones, or fix the file and run this again.`,
    )
    process.exitCode = 2
  }
}
await main()
