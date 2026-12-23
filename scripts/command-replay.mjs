#!/usr/bin/env node
/**
 * 拿本机的真实命令回放面板的授权判断（server/grants/replay.ts）：会弹卡的占多少、为什么弹、和上一次比多了哪些。
 * 改授权规则、守卫之前跑一次记下现状，改完再跑一次看差别。只读、不执行任何命令；结果只写在本机
 * （默认项目的 .tmp/command-replay.json，不进仓库），里面是命令的形状和指纹，没有原文。
 *
 * 用法：
 *   node scripts/command-replay.mjs                     # 面板的数据目录（AGENT_PANEL_DATA 或 ~/.agent-panel）
 *   node scripts/command-replay.mjs <目录或文件...>       # 数据目录、放导出对话（*.task.json）的目录、命令数组 json
 *   node scripts/command-replay.mjs <目录> --show 20     # 另外把要弹卡的命令原文打出来（只在终端里）
 *   node scripts/command-replay.mjs <目录> --out <文件>  # 结果写到别处，也和那里的上一次比
 *   node scripts/command-replay.mjs <目录> --keep        # 只对比，不更新上一次的结果
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { tsImport } from 'tsx/esm/api'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const take = (name, value = true) => {
  const i = args.indexOf(name)
  if (i < 0) return undefined
  return args.splice(i, value ? 2 : 1)[value ? 1 : 0]
}
const out = path.resolve(take('--out') ?? path.join(root, '.tmp/command-replay.json'))
const show = Number(take('--show') ?? 0)
const keep = !!take('--keep', false)
const sources = args.length ? args : [process.env.AGENT_PANEL_DATA || path.join(homedir(), '.agent-panel')]

/** 这些目录里没有对话，跳过免得在大仓库里走很久 */
const SKIP = new Set(['node_modules', '.git', 'worktrees', 'cache', 'logs', 'run-skills', 'plugins'])
function* files(p) {
  if (statSync(p).isFile()) return yield p
  for (const e of readdirSync(p, { withFileTypes: true })) {
    const full = path.join(p, e.name)
    if (e.isDirectory() && !SKIP.has(e.name)) yield* files(full)
    else if (e.isFile() && /\.(json|jsonl)$/.test(e.name)) yield full
  }
}
const json = (text) => {
  try {
    return JSON.parse(text)
  } catch {
    return undefined // 不是 JSON、或者崩溃时只写了一半的那一行
  }
}
/** 一个文件里的对话，每个是一串消息；不是对话文件的返回空 */
function conversations(file) {
  if (file.endsWith('.messages.jsonl')) {
    // 同一条消息后写的那一行盖掉前面的（server/tasks/messages-file.ts）
    const byId = new Map()
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      const m = line.trim() && json(line)
      if (m?.id) byId.set(m.id, m)
    }
    return [[...byId.values()]]
  }
  if (!file.endsWith('.json')) return []
  const text = readFileSync(file, 'utf8')
  // 数据目录里有很多别的 JSON：先看一眼开头，不像的不解析
  if (/^\s*\[\s*"/.test(text.slice(0, 200))) {
    const list = json(text)
    return Array.isArray(list) ? [[{ tools: list.map((c) => ({ kind: 'run', input: String(c) })) }]] : []
  }
  if (!text.slice(0, 400).includes('agent-panel/task')) return []
  const pack = json(text)
  return [pack?.task, ...(pack?.children ?? [])].map((c) => c?.messages ?? [])
}

const commands = []
let convs = 0
for (const s of sources) {
  if (!existsSync(s)) {
    console.error(`找不到 ${s}`)
    process.exit(1)
  }
  for (const f of files(path.resolve(s)))
    for (const messages of conversations(f)) {
      const found = messages.flatMap((m) => m.tools ?? []).filter((x) => x.kind === 'run')
      // 太长的命令存进对话时中间截掉过，判断会不准，不算
      commands.push(...found.map((x) => x.input || x.label).filter((c) => c && !/个字符没有显示）$/.test(c)))
      if (found.length) convs++
    }
}
const unique = [...new Set(commands)]
if (!unique.length) {
  console.error('没有找到命令：给面板的数据目录，或者放着导出对话（*.task.json）的目录')
  process.exit(1)
}

// 服务端模块加载时按 AGENT_PANEL_DATA 定数据目录：给一个临时的，免得碰到真的那份
const data = mkdtempSync(path.join(tmpdir(), 'agent-panel-command-replay-'))
process.on('exit', () => rmSync(data, { recursive: true, force: true }))
process.env.AGENT_PANEL_DATA = data
// 原因按中文写，不随系统语言变
writeFileSync(path.join(data, 'settings.json'), '{"language":"zh"}')
await tsImport('../server/lang.ts', import.meta.url)
const { replayCommand, commandShapes } = await tsImport('../server/grants/replay.ts', import.meta.url)

// 导出里没有项目目录：给一个对不上任何命令的，删项目根这一条因此量不出来
const PROJECT = path.join(tmpdir(), 'replay-project')
const hash = (s) => createHash('sha1').update(s).digest('hex').slice(0, 12)
const rows = unique.map((command) => ({ command, id: hash(command), ...replayCommand(command, PROJECT) }))

const count = (list, key) => {
  const n = new Map()
  for (const x of list) for (const k of [key(x)].flat()) n.set(k, (n.get(k) ?? 0) + 1)
  return [...n].sort((a, b) => b[1] - a[1])
}
const pct = (n) => `${((n / rows.length) * 100).toFixed(1)}%`
const brief = (command) => {
  const s = commandShapes(command).join(' ; ')
  return s.length > 160 ? `${s.slice(0, 160)}…` : s
}

console.log(`${convs} 个对话里 ${commands.length} 条命令，去掉重复 ${unique.length} 条`)
for (const [k, n] of count(rows, (r) => r.outcome)) console.log(`  ${k}  ${n}（${pct(n)}）`)
const risky = rows.filter((r) => r.risky)
const first = risky.filter((r) => r.guard).length
console.log(
  `授权判断要问的：${risky.length} 条（${pct(risky.length)}）${first ? `，其中 ${first} 条守卫会先退回` : ''}`,
)
for (const [k, n] of count(risky, (r) => r.risky)) console.log(`  ${n}  ${k}`)
console.log('退回的，按守卫：')
for (const [k, n] of count(
  rows.filter((r) => r.guard),
  (r) => r.guard,
))
  console.log(`  ${n}  ${k}`)
if (show) {
  console.log(`要问的命令原文（前 ${show} 条，别贴到仓库里）：`)
  for (const r of risky.slice(0, show)) console.log(`  [${r.risky}] ${r.command.replaceAll('\n', '⏎').slice(0, 300)}`)
}

const shapes = Object.fromEntries(count(rows, (r) => commandShapes(r.command)))
const was = existsSync(out) ? json(readFileSync(out, 'utf8')) : undefined
if (was?.commands) {
  console.log(`\n和上一次（${was.at}，${was.total} 条，要问 ${((was.asks / was.total) * 100).toFixed(1)}%）比：`)
  const both = rows.filter((r) => r.id in was.commands)
  const old = (r) => was.commands[r.id]
  const changed = both.filter((r) => old(r) !== r.outcome)
  console.log(`  两次都有的 ${both.length} 条里，结论变了 ${changed.length} 条`)
  for (const [k, n] of count(changed, (r) => `${old(r)} → ${r.outcome}`)) {
    console.log(`  ${k}：${n} 条`)
    const same = changed.filter((r) => `${old(r)} → ${r.outcome}` === k)
    for (const [s, m] of count(same, (r) => brief(r.command)).slice(0, 10)) console.log(`    ${m}  ${s}`)
  }
  const fresh = Object.entries(shapes).filter(([s]) => !(s in was.shapes))
  console.log(`  新出现的写法 ${fresh.length} 种${fresh.length ? '：' : ''}`)
  for (const [s, n] of fresh.slice(0, 20)) console.log(`    ${n}  ${s}`)
}
if (!keep) {
  mkdirSync(path.dirname(out), { recursive: true })
  const commandsOut = Object.fromEntries(rows.map((r) => [r.id, r.outcome]))
  const saved = { at: new Date().toISOString(), total: rows.length, asks: risky.length, commands: commandsOut, shapes }
  writeFileSync(out, `${JSON.stringify(saved, null, 1)}\n`)
  console.log(`\n结果记在 ${out}，下次跑会和它比`)
}
