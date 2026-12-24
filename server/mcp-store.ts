import { existsSync } from 'node:fs'
import { readFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { Hono } from 'hono'
import { CLIS, type CliDefinition } from '../shared/clis.ts'
import type { McpStore } from '../shared/cli-spec.ts'
import { McpServer, type McpEntry, type McpOverview, type McpTestResult } from '../shared/library.ts'
import { t } from '../shared/i18n.ts'
import { splitZhTitleLine, titleOfTool } from '../shared/mcp-catalog/tool-titles.ts'
import { paramsOf } from '../shared/mcp-catalog/describe.ts'
import { mcpServerObject, sameServer, type McpActivation } from '../shared/mcp-library/inject.ts'
import { loadProjectMcp, saveProjectMcp } from './mcp-library/file.ts'
import { tomlBlock } from '../shared/mcp-library/manual.ts'
import { expandHome } from './cli/extras.ts'
import { openMcp, type McpSession } from './mcp-client/session.ts'
import { writeCliConfigJson, writeCliConfigText } from './cli/config-write.ts'
import { outsideScope } from './cli/outside.ts'
import { isPluginEntry } from '../shared/mcp-library/plugin-entry.ts'
import type { MountWrite } from '../shared/mounts/ledger.ts'
import { readLedger } from './mounts/ledger.ts'
import { McpSaveMode } from '../shared/api-contract/mcp-library.ts'
import { getSettings } from './settings.ts'
import { cliSettings } from '../shared/settings.ts'
import { pageMcp, withStoredSecrets } from './secrets/mcp.ts'

/**
 * 用户装的 MCP 工具（ADR 0104 三期）：在面板里装的存面板自己的库（mcp-library/file.ts），启动 CLI 时带过去；
 * CLI 没有按启动带的办法（定义里没写 mcpStore.inject）时才写进它自己的配置，界面上注明。
 * 各 CLI 自己配置里已有的条目（用 claude mcp add 等加的）照样列出来，但只读，要在面板里管就「收进面板」：
 * 复制一份进库，它自己配置里那份原样留着，面板外照常用（ADR 0113，以前会删掉，在终端里就用不了了）。
 * 面板自己写进 CLI 配置的（挂载的、插件给面板外用的入口）不算用户装的，这里不列。
 */

type Def = CliDefinition & { mcpStore: McpStore }
const managed = (): Def[] => CLIS.filter((d): d is Def => !!d.mcpStore)
const fileOf = (d: Def) => expandHome(d.mcpStore.file)

// ---- TOML：只处理 [mcp_servers.名字] 这几段，文件里别的内容原样保留 ----

type Val = string | number | boolean | Val[] | { [k: string]: Val }

/** 解析 TOML 的值（字符串、数字、布尔、数组、内联表）；返回值和读到的位置 */
function tomlValue(s: string, i = 0): [Val, number] {
  const ws = () => {
    while (i < s.length && /[\s,]/.test(s[i])) i++
  }
  ws()
  const c = s[i]
  if (s.startsWith('"""', i) || s.startsWith("'''", i)) {
    const q = s.slice(i, i + 3)
    const end = s.indexOf(q, i + 3)
    const raw = s.slice(i + 3, end < 0 ? s.length : end).replace(/^\r?\n/, '')
    return [q === '"""' ? unescapeToml(raw) : raw, (end < 0 ? s.length : end) + 3]
  }
  if (c === '"') {
    let j = i + 1
    while (j < s.length && s[j] !== '"') j += s[j] === '\\' ? 2 : 1
    return [unescapeToml(s.slice(i + 1, j)), j + 1]
  }
  if (c === "'") {
    const end = s.indexOf("'", i + 1)
    return [s.slice(i + 1, end < 0 ? s.length : end), (end < 0 ? s.length : end) + 1]
  }
  if (c === '[') {
    const out: Val[] = []
    i++
    for (;;) {
      ws()
      if (i >= s.length || s[i] === ']') return [out, i + 1]
      if (s[i] === '#') {
        while (i < s.length && s[i] !== '\n') i++
        continue
      }
      const [v, n] = tomlValue(s, i)
      out.push(v)
      i = n
    }
  }
  if (c === '{') {
    const out: Record<string, Val> = {}
    i++
    for (;;) {
      ws()
      if (i >= s.length || s[i] === '}') return [out, i + 1]
      const m = /^("(?:[^"\\]|\\.)*"|'[^']*'|[\w.-]+)\s*=\s*/.exec(s.slice(i))
      if (!m) return [out, s.length]
      i += m[0].length
      const [v, n] = tomlValue(s, i)
      out[unquoteKey(m[1])] = v
      i = n
    }
  }
  const m = /^[^\s,\]}#]+/.exec(s.slice(i))
  const raw = m?.[0] ?? ''
  const v: Val = raw === 'true' ? true : raw === 'false' ? false : Number.isNaN(Number(raw)) ? raw : Number(raw)
  return [v, i + raw.length]
}

const unescapeToml = (v: string) =>
  v.replace(/\\(u[0-9a-fA-F]{4}|["\\nrt]|\r?\n\s*)/g, (_, c: string) =>
    c[0] === 'u'
      ? String.fromCharCode(parseInt(c.slice(1), 16))
      : (({ n: '\n', r: '\r', t: '\t' } as any)[c] ?? (c.length > 1 ? '' : c)),
  )

function unquoteKey(k: string) {
  if (k.startsWith('"')) return unescapeToml(k.slice(1, -1))
  if (k.startsWith("'")) return k.slice(1, -1)
  return k
}

/** 表头 [a.b."c d"] 拆成各段 */
function headerParts(h: string) {
  const out: string[] = []
  const re = /\s*("(?:[^"\\]|\\.)*"|'[^']*'|[^.\s"']+)\s*(?:\.|$)/y
  for (let m; (m = re.exec(h)) && m[0];) out.push(unquoteKey(m[1]))
  return out
}

interface Section {
  parts: string[]
  /** 表头所在行和结束行（不含） */
  from: number
  to: number
}

function tomlSections(lines: string[]): Section[] {
  const out: Section[] = []
  lines.forEach((l, i) => {
    const m = /^\s*\[(?!\[)(.+?)\]\s*(?:#.*)?$/.exec(l)
    if (!m) return
    if (out.length) out.at(-1)!.to = i
    out.push({ parts: headerParts(m[1]), from: i, to: lines.length })
  })
  return out
}

/** 一段里的键值（多行数组、多行字符串按整体读） */
function tomlBody(lines: string[]): Record<string, Val> {
  const text = lines.join('\n')
  const out: Record<string, Val> = {}
  let i = 0
  while (i < text.length) {
    const rest = text.slice(i)
    const m = /^\s*(?:#[^\n]*\n|("(?:[^"\\]|\\.)*"|'[^']*'|[\w.-]+)\s*=\s*)/.exec(rest)
    if (!m) break
    i += m[0].length
    if (!m[1]) continue
    const [v, n] = tomlValue(text, i)
    out[unquoteKey(m[1])] = v
    i = n
  }
  return out
}

/** 整个 TOML 文件读成对象：[a.b] 表头按段嵌套（[[数组表]] 不处理），给识别 CLI 配置用 */
export function parseToml(text: string): Record<string, Val> {
  const lines = text.split(/\r?\n/)
  const secs = tomlSections(lines)
  const root = tomlBody(lines.slice(0, secs[0]?.from ?? lines.length))
  for (const sec of secs) {
    let cur: Record<string, Val> = root
    for (const k of sec.parts) {
      const next = cur[k]
      cur = (next && typeof next === 'object' && !Array.isArray(next) ? next : (cur[k] = {})) as Record<string, Val>
    }
    Object.assign(cur, tomlBody(lines.slice(sec.from + 1, sec.to)))
  }
  return root
}

const asStrings = (v: Val | undefined) => (Array.isArray(v) ? v.map(String) : [])
const asRecord = (v: Val | undefined): Record<string, string> =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, String(x)]))
    : {}

export function readToml(text: string, s: McpStore): Record<string, McpServer> {
  const lines = text.split(/\r?\n/)
  const secs = tomlSections(lines).filter((x) => x.parts[0] === s.key && x.parts.length >= 2)
  const byName = new Map<string, Record<string, Val>>()
  for (const sec of secs) {
    const cur = byName.get(sec.parts[1]) ?? {}
    const body = tomlBody(lines.slice(sec.from + 1, sec.to))
    if (sec.parts.length === 2) Object.assign(cur, body)
    else if (sec.parts.length === 3) cur[sec.parts[2]] = body
    byName.set(sec.parts[1], cur)
  }
  const out: Record<string, McpServer> = {}
  for (const [name, o] of byName) out[name] = fromObject(name, o, s)
  return out
}

export function writeToml(text: string, s: McpStore, sv: McpServer | null, name: string) {
  const lines = text.split(/\r?\n/)
  const drop = new Set<number>()
  for (const sec of tomlSections(lines))
    if (sec.parts[0] === s.key && sec.parts[1] === name) for (let i = sec.from; i < sec.to; i++) drop.add(i)
  let kept = lines
    .filter((_, i) => !drop.has(i))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd()
  if (sv) kept += `${kept ? '\n\n' : ''}${tomlBlock(sv, s)}`
  return kept + '\n'
}

// ---- JSON ----

function fromObject(name: string, o: Record<string, any>, s: McpStore): McpServer {
  const url = String(o[s.urlKey] ?? o.url ?? o.httpUrl ?? '')
  const stdio = !!o.command || !url
  // 读别人写的配置，名字不卡格式（只有面板自己新建时才限制）
  return {
    name,
    ...McpServer.omit({ name: true }).parse({
      transport: stdio ? 'stdio' : 'http',
      command: stdio ? String(o.command ?? '') : '',
      args: stdio ? asStrings(o.args) : [],
      env: stdio ? asRecord(o.env) : {},
      url: stdio ? '' : url,
      headers: stdio ? {} : asRecord(o[s.headersKey] ?? o.headers ?? o.http_headers),
    }),
  }
}

/**
 * 从 { 名字: 配置 } 的表里读出工具。项目里各种 mcpServers / servers 写法共用这一处：
 * Claude Code、Cursor 的 mcpServers 和 VS Code 的 servers 字段名不同，但条目结构一样（见 server/projects/mcp.ts）
 */
export function readServerTable(table: Record<string, any>, s: McpStore): Record<string, McpServer> {
  const out: Record<string, McpServer> = {}
  for (const [name, v] of Object.entries(table))
    if (v && typeof v === 'object') out[name] = fromObject(name, v as any, s)
  return out
}

async function readText(file: string) {
  return existsSync(file) ? await readFile(file, 'utf8') : ''
}

async function readJsonFile(file: string): Promise<Record<string, any>> {
  const text = await readText(file)
  if (!text.trim()) return {}
  try {
    const v = JSON.parse(text)
    if (v && typeof v === 'object' && !Array.isArray(v)) return v
  } catch {
    // 不是合法的 JSON：按没有处理
  }
  // 读不懂就不动它：写回去会把用户的其他配置弄丢
  throw new Error(t('{file} 不是有效的 JSON，没有改动', { file }))
}

/** 一个 CLI 里装的全部 MCP 工具 */
export async function readServers(d: Def): Promise<Record<string, McpServer>> {
  const s = d.mcpStore
  const file = fileOf(d)
  if (s.format === 'toml') return readToml(await readText(file), s)
  const obj = (await readJsonFile(file))[s.key]
  const out: Record<string, McpServer> = {}
  if (obj && typeof obj === 'object')
    for (const [name, v] of Object.entries(obj))
      if (v && typeof v === 'object') out[name] = fromObject(name, v as any, s)
  return out
}

/** 比较两个目录是不是同一个：Claude Code 在 Windows 上存的键是正斜杠，盘符大小写也可能不同 */
const samePath = (a: string, b: string) => {
  const norm = (p: string) => {
    const r = path.resolve(p).replace(/\\/g, '/').replace(/\/+$/, '')
    return process.platform === 'win32' ? r.toLowerCase() : r
  }
  return norm(a) === norm(b)
}

/**
 * 各 CLI 在自己的全局配置里按项目目录另存的 MCP（定义里的 mcpStore.projectTable，例如 Claude Code 的 local scope）。
 * 只读；读不到、读不懂的 CLI 跳过（这是顺带识别，不该让项目 MCP 页报错）
 */
export async function agentProjectServers(dir: string) {
  const out: { cli: string; file: string; servers: Record<string, McpServer>; raw: Record<string, unknown> }[] = []
  for (const d of managed()) {
    const s = d.mcpStore
    if (!s.projectTable || s.format !== 'json') continue
    const file = fileOf(d)
    if (!existsSync(file)) continue
    try {
      const table = (await readJsonFile(file))[s.projectTable]
      if (!table || typeof table !== 'object') continue
      const hit = Object.entries(table as Record<string, any>).find(([k]) => samePath(k, dir))?.[1]
      const raw = hit?.[s.key]
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
      const servers: Record<string, McpServer> = {}
      for (const [name, v] of Object.entries(raw))
        if (v && typeof v === 'object') servers[name] = fromObject(name, v as any, s)
      if (Object.keys(servers).length) out.push({ cli: d.name, file: d.mcpStore.file, servers, raw })
    } catch {
      continue
    }
  }
  return out
}

const putServer = (d: Def, sv: McpServer) => outsideScope(d.id, 'mcp-store', () => putServerFile(d, sv))
export const dropServer = (d: Def, name: string) => outsideScope(d.id, 'mcp-store', () => dropServerFile(d, name))

async function putServerFile(d: Def, sv: McpServer) {
  const s = d.mcpStore
  const file = fileOf(d)
  if (s.format === 'toml') {
    await mkdir(path.dirname(file), { recursive: true })
    return writeCliConfigText(file, writeToml(await readText(file), s, sv, sv.name))
  }
  const root = await readJsonFile(file)
  const table = (root[s.key] && typeof root[s.key] === 'object' ? root[s.key] : {}) as Record<string, any>
  table[sv.name] = mcpServerObject(sv, s, table[sv.name])
  root[s.key] = table
  await writeCliConfigJson(file, root)
}

async function dropServerFile(d: Def, name: string) {
  const s = d.mcpStore
  const file = fileOf(d)
  if (!existsSync(file)) return
  if (s.format === 'toml') return writeCliConfigText(file, writeToml(await readText(file), s, null, name))
  const root = await readJsonFile(file)
  if (!root[s.key] || !(name in root[s.key])) return
  delete root[s.key][name]
  await writeCliConfigJson(file, root)
}

/** 账本里的一处在它的配置里是哪条路径：TOML 记的是表名（mcp_servers.名字），JSON 记的是键路径 */
const writePath = (w: MountWrite) =>
  w.kind === 'toml-table' ? headerParts(w.table) : w.kind === 'json-key' ? w.path : []

/** 挂载时写进各 CLI 配置的 MCP 条目名 */
async function mountedNames(): Promise<Map<string, Set<string>>> {
  const { agents } = await readLedger()
  return new Map(
    managed().map((d) => [
      d.id,
      new Set(
        (agents[d.id]?.writes ?? []).flatMap((w) => {
          const [key, name] = writePath(w)
          return key === d.mcpStore.key && name ? [name] : []
        }),
      ),
    ]),
  )
}

export async function mcpOverview(): Promise<McpOverview> {
  // 停用的 CLI 不在列表和安装目标里出现
  const settings = await getSettings()
  const defs = managed().filter((d) => cliSettings(settings, d.id).enabled)
  const per = await Promise.all(defs.map((d) => readServers(d).catch(() => ({}) as Record<string, McpServer>)))
  const lib = await loadProjectMcp()
  const mounted = await mountedNames()
  const by = new Map<string, McpEntry>()
  const ownIn = new Map<string, string[]>()
  const alsoIn = new Map<string, string[]>()
  defs.forEach((d, i) => {
    for (const sv of Object.values(per[i])) {
      // 面板自己写进去的：挂载的那几条、插件给面板外用的入口，不是用户装的
      if (isPluginEntry(sv) || mounted.get(d.id)?.has(sv.name)) continue
      // 面板库里有的以库里的为准：退回写进配置的那几份不另列；能注入的 CLI 里还有同名的是用户自己的
      // （收进面板时留着的，或者他另外配的），面板不动，标出来
      const p = lib[sv.name]
      if (p) {
        const to = sameServer(sv, p.server) ? alsoIn : ownIn
        if (d.mcpStore.inject) to.set(sv.name, [...(to.get(sv.name) ?? []), d.id])
        continue
      }
      // 只在 CLI 自己配置里的：只读
      const cur = by.get(sv.name)
      if (cur) cur.clis.push(d.id)
      else by.set(sv.name, { ...sv, clis: [d.id], activation: 'global', own: true })
    }
  })
  for (const [name, e] of Object.entries(lib)) {
    const clis = e.clis.filter((id) => defs.some((d) => d.id === id))
    const fallback = clis.filter((id) => !defs.find((d) => d.id === id)?.mcpStore.inject)
    by.set(name, {
      ...e.server,
      clis,
      activation: e.activation,
      ...(fallback.length && { fallback }),
      ...(ownIn.has(name) && { ownIn: ownIn.get(name) }),
      ...(alsoIn.has(name) && { alsoIn: alsoIn.get(name) }),
    })
  }
  return {
    clis: defs.map((d) => ({ id: d.id, name: d.name, file: fileOf(d), perProject: !!d.mcpStore.inject })),
    servers: [...by.values()].sort((a, b) => a.name.localeCompare(b.name)),
  }
}

/**
 * 保存一个条目（「MCP 工具」页和项目设置里的 MCP 共用这一个入口）：存进面板库，启动 CLI 时带过去——
 * 全局的每轮都带，按项目的只给打开了它的项目带。不能注入的 CLI 退回写进它自己的配置（没选它就移除）。
 * 能注入的 CLI 自己的配置一律不动：里面同名的那份是它在面板外用的（ADR 0113，以前内容一样就顺手清掉）。
 * mode 写明是新建还是修改：新建时名字已经有了就报错，不然会把那条连同它的令牌一起盖掉。
 * activation 不给时保持原来的（新条目是全局）
 */
export async function saveMcpEntry(
  sv: McpServer,
  want: string[],
  { mode, activation }: { mode: McpSaveMode; activation?: McpActivation },
) {
  if (mode === 'create') await rejectTaken(sv.name)
  const lib = await loadProjectMcp()
  const act = activation ?? lib[sv.name]?.activation ?? 'global'
  for (const d of managed())
    if (!d.mcpStore.inject) await (want.includes(d.id) ? putServer(d, sv) : dropServer(d, sv.name))
  lib[sv.name] = { server: sv, clis: want, activation: act }
  await saveProjectMcp(lib)
}

/** 新建时的重名判断，和界面同一个口径：列表上有的都算，包括只在 Agent 自己配置里的 */
async function rejectTaken(name: string) {
  const had = (await mcpOverview()).servers.find((x) => x.name === name)
  if (!had) return
  throw new Error(
    had.own
      ? t('Agent 自己的配置里已经有「{name}」了：在「MCP 工具」页把它收进面板再改，或者换个名字', { name })
      : t('已经有「{name}」这个 MCP 工具了：去「MCP 工具」页改它，或者换个名字', { name }),
  )
}

/**
 * 删掉面板库里的一个条目，连同退回写进配置的几份。能注入的 CLI 自己配置里同名的那份是它在面板外用的，不删：
 * 删完以后它照旧列成「Agent 自己的配置」
 */
export async function deleteMcpEntry(name: string) {
  const lib = await loadProjectMcp()
  if (!lib[name]) throw new Error(t('「{name}」在 Agent 自己的配置里，面板不改它；先「收进面板」', { name }))
  for (const d of managed()) if (!d.mcpStore.inject) await dropServer(d, name)
  delete lib[name]
  await saveProjectMcp(lib)
}

/**
 * 把各 CLI 自己配置里的一个条目收进面板库（全局生效）：以第一个 CLI 里的内容为准，内容一样的 CLI 都算交给它们。
 * 只复制，各 CLI 自己配置里那份一律不动：面板外直接开的 CLI 继续用它。面板启动 CLI 时库里的同名条目盖过配置里的，不会变成两份
 */
export async function adoptMcpEntry(name: string) {
  const lib = await loadProjectMcp()
  if (lib[name]) throw new Error(t('「{name}」已经在面板里了', { name }))
  const found: { cli: string; sv: McpServer }[] = []
  for (const d of managed()) {
    const sv = (await readServers(d).catch(() => ({}) as Record<string, McpServer>))[name]
    if (sv) found.push({ cli: d.id, sv })
  }
  if (!found.length) throw new Error(t('没有这个工具：{name}', { name }))
  const p = McpServer.safeParse(found[0].sv)
  if (!p.success) throw new Error(t('工具名只能用字母、数字、- 和 _'))
  const same = found.filter((x) => sameServer(x.sv, p.data))
  lib[name] = { server: p.data, clis: same.map((x) => x.cli), activation: 'global' }
  await saveProjectMcp(lib)
}

/**
 * 插件声明的 MCP 服务（插件接口 11）退回全局写入：只对没有每轮注入（mcpStore.inject）的 CLI。
 * prev 是上次面板替插件写进去的，want 是现在该有的：prev 里不再要的删掉（内容和当时写的一样才删，用户改过的不动），
 * want 里的写进去（已有同名、但不是面板上次写的那份时不覆盖，那是用户自己配的）。返回实际写进去的
 */
export async function syncFallbackServers(want: McpServer[], prev: McpServer[]): Promise<McpServer[]> {
  const written: McpServer[] = []
  for (const d of managed()) {
    const cur = await readServers(d).catch(() => ({}) as Record<string, McpServer>)
    // 现在能在启动时带的 CLI（以前不能、退回写过的，例如 Pi）：上次写进去的那份清掉，不再写
    if (d.mcpStore.inject) {
      for (const old of prev) if (cur[old.name] && sameServer(cur[old.name], old)) await dropServer(d, old.name)
      continue
    }
    for (const old of prev)
      if (!want.some((w) => w.name === old.name) && cur[old.name] && sameServer(cur[old.name], old))
        await dropServer(d, old.name)
    for (const sv of want) {
      const have = cur[sv.name]
      const ours = prev.find((x) => x.name === sv.name)
      if (have && !(ours && sameServer(have, ours)) && !sameServer(have, sv)) continue
      if (!have || !sameServer(have, sv)) await putServer(d, sv)
      if (!written.some((w) => w.name === sv.name)) written.push(sv)
    }
  }
  return written
}

/**
 * 连上去问一下有哪些工具：能确认配置是对的。
 * cwd 给了就在那个目录里启动（项目里的配置常写相对路径，例如 UEToVS 的 --solution-dir .），不给用面板自己的目录
 */
export async function testMcp(sv: McpServer, cwd = process.cwd()): Promise<McpTestResult> {
  const tools = (r: any) =>
    (r?.tools ?? []).map((x: any) => {
      const shown = titleOfTool(x)
      // 说明里给面板认中文名的「Title (zh): …」那一行不显示
      const { description } = splitZhTitleLine(String(x.description ?? ''))
      // 参数表也带上：外部工具缓存（mcp-catalog/external-titles.ts）存下来，提示词和「参数传错」提醒照它写
      return { name: String(x.name), description, ...(shown && { shown }), params: paramsOf(x.inputSchema) }
    })
  // 连接和握手走面板统一的 MCP 客户端（server/mcp-client/session.ts），这里只问一次工具表就关掉
  let s: McpSession | undefined
  try {
    s = await openMcp(sv, cwd)
    return { ok: true, server: s.serverName, tools: tools(await s.request('tools/list', {}, 20_000)) }
  } catch (e) {
    return { ok: false, error: (e as Error).message || t('没有回应'), tools: [] }
  } finally {
    s?.close()
  }
}

/** 请求里的生效方式：只认两个值，别的当没给（保持原来的） */
const activationOf = (v: unknown): McpActivation | undefined => (v === 'global' || v === 'project' ? v : undefined)

/** 存着的同名条目：面板库里的在前，再是各 CLI 自己配置里的。页面只有令牌的末四位，照它们换回原文 */
async function storedServers(name: string): Promise<McpServer[]> {
  const own = managed().map((d) =>
    readServers(d).then(
      (all) => all[name],
      () => undefined,
    ),
  )
  return [(await loadProjectMcp())[name]?.server, ...(await Promise.all(own))].filter((x): x is McpServer => !!x)
}

/** 页面拿一个条目来测试连接：遮过的令牌换成存着的 */
export async function testMcpRequest(body: unknown): Promise<McpTestResult> {
  const sv = parseMcpServer(body)
  return testMcp(withStoredSecrets(sv, await storedServers(sv.name)))
}

/** 请求里的 MCP 配置：名字合法、该填的填了 */
export function parseMcpServer(v: unknown): McpServer {
  const p = McpServer.safeParse(v)
  if (!p.success) throw new Error(t('工具名只能用字母、数字、- 和 _'))
  const sv = p.data
  if (sv.transport === 'stdio' && !sv.command.trim()) throw new Error(t('要填启动命令'))
  if (sv.transport === 'http' && !/^https?:\/\//.test(sv.url)) throw new Error(t('地址要以 http:// 或 https:// 开头'))
  return sv
}

/** 两个保存接口（/mcp-tools、/project-mcp）共用：核对请求体再存，名字以地址里的为准 */
export async function saveMcpRequest(name: string, body: any) {
  const known = await storedServers(name)
  const sv = withStoredSecrets(parseMcpServer({ ...body?.server, name }), known)
  const mode = McpSaveMode.safeParse(body?.mode)
  // 不猜：按修改处理会盖掉同名的，按新建处理又会让真的在改的人存不上
  if (!mode.success)
    throw new Error(
      t('没写明是新建还是修改（mode 写 create 或 update），没有保存。页面是面板更新前打开的话，刷新一下再存'),
    )
  await saveMcpEntry(sv, body.clis ?? [], {
    mode: mode.data,
    activation: activationOf(body.activation),
  })
}

export function mcpApi() {
  const guard = (fn: (c: any) => Promise<Response>) => async (c: any) => {
    try {
      return await fn(c)
    } catch (e) {
      return c.json({ error: (e as Error).message }, 400)
    }
  }
  return (
    new Hono()
      .get(
        '/',
        guard(async (c) => c.json(pageMcp(await mcpOverview()))),
      )
      .post(
        '/test',
        guard(async (c) => c.json(await testMcpRequest(await c.req.json()))),
      )
      // 存进面板库，交给选中的 CLI
      .put(
        '/:name',
        guard(async (c) => {
          await saveMcpRequest(c.req.param('name'), await c.req.json())
          return c.json(pageMcp(await mcpOverview()))
        }),
      )
      .delete(
        '/:name',
        guard(async (c) => {
          await deleteMcpEntry(c.req.param('name'))
          return c.json(pageMcp(await mcpOverview()))
        }),
      )
      // Agent 自己配置里的条目收进面板库，它自己那份留着
      .post(
        '/:name/adopt',
        guard(async (c) => {
          await adoptMcpEntry(c.req.param('name'))
          return c.json(pageMcp(await mcpOverview()))
        }),
      )
  )
}

/** 逐个 CLI 读写全局配置里的条目：给 mcp-library/cli-entry.ts（插件把自己的入口装进面板外的 CLI）用 */
export {
  managed as mcpManagedClis,
  readServers as readCliServers,
  putServer as putCliServer,
  dropServer as dropCliServer,
  fileOf as cliMcpFile,
}
