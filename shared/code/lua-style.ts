/**
 * Lua 的轻量风格检查（登记在 ./style-checks.ts）：对照 skills/ue/lua-code-style 里机器能认的几条。
 * 只认写法、不做语义：宁可漏提醒，不误报——拿不准的形状一律不算
 */
import type { StyleCheck, StyleCheckInput, StyleFinding } from './style-checks.ts'

const SKILL = 'lua-code-style'
const LUA = /\.lua$/i

const ANNOTATION = /^\s*---\s*@/
const COMMENT = /^\s*--/
const isNote = (l: string) => COMMENT.test(l) && !ANNOTATION.test(l)
const isCode = (l: string) => l.trim() !== '' && !COMMENT.test(l)

/** 函数头：function a.b:c( / local function f( / a.b = function( */
function fnName(line: string): string | undefined {
  return (
    /^\s*(?:local\s+)?function\s+([A-Za-z_][\w.:]*)\s*\(/.exec(line)?.[1] ??
    /^\s*(?:local\s+)?([A-Za-z_][\w.]*)\s*=\s*function\s*\(/.exec(line)?.[1]
  )
}

const shortName = (n: string) => n.split(/[.:]/).pop() ?? n

const one = (key: string, text: string): StyleFinding[] => [{ key, text }]

/** 同一种问题出在好几个函数上时合成一条：key 带上全部名字，文字列前几个 */
function merged(kind: string, names: string[], text: (list: string) => string): StyleFinding[] {
  const uniq = [...new Set(names)]
  if (!uniq.length) return []
  const list =
    uniq
      .slice(0, 5)
      .map((n) => `\`${shortName(n)}\``)
      .join('、') + (uniq.length > 5 ? ` 等 ${uniq.length} 个函数` : '')
  return one(`${kind}:${uniq.sort().join(',')}`, text(list))
}

/** self 成员没在 ---@field 里声明（只看写：self.X = …；读的可能是蓝图 / C++ 属性） */
function undeclaredFields({ added, before }: StyleCheckInput): StyleFinding[] {
  const all = `${before}\n${added.join('\n')}`
  const declared = new Set(
    [...all.matchAll(/---\s*@field\s+(?:(?:private|protected|public|package)\s+)?([A-Za-z_]\w*)/g)].map((m) => m[1]),
  )
  const written = new Set<string>()
  for (const l of added) {
    if (!isCode(l)) continue
    for (const m of l.matchAll(/\bself\.([A-Za-z_]\w*)\s*=(?!=)/g)) if (!declared.has(m[1]!)) written.add(m[1]!)
  }
  if (!written.size) return []
  const names = [...written]
  const hasClass = /---\s*@class\b/.test(all)
  const list = names
    .slice(0, 8)
    .map((n) => `\`${n}\``)
    .join('、')
  const more = names.length > 8 ? ` 等 ${names.length} 个` : ''
  const where = hasClass ? '类声明的 `---@field`' : '文件顶部的 `---@class` 声明（现在没有）和 `---@field`'
  return one(
    `fields:${names.sort().join(',')}`,
    `self 成员 ${list}${more} 没声明：补进${where}，写类型和一句说明；初值只在构造 / Init 里赋（UnLua 蓝图变量、C++ 属性不用声明）。`,
  )
}

/** 函数上方的说明注释超过两行（---@param / @return 这类注解不算） */
function longDocs({ added }: StyleCheckInput): StyleFinding[] {
  const names: string[] = []
  added.forEach((line, i) => {
    const name = fnName(line)
    if (!name) return
    let n = 0
    for (let j = i - 1; j >= 0 && COMMENT.test(added[j]!); j--) if (isNote(added[j]!)) n++
    if (n > 2) names.push(name)
  })
  return merged('doc', names, (list) => `${list} 上方的说明超过两行：只留一两行说它做什么，不写实现步骤和调用时序。`)
}

const NOISE: { kind: string; re: RegExp; text: string }[] = [
  {
    kind: 'step',
    re: /^\s*--+\s*(?:\d{1,2}\s*[.、)）]|第[一二三四五六七八九十\d]+步|步骤\s*\d)/,
    text: '步骤编号注释（`-- 1. …`）：代码自己说得清就删掉，步骤多就拆成命名清楚的函数。',
  },
  {
    kind: 'history',
    re: /^\s*--+\s*(?:(?:新增|修改|修复|删除|改为|改成)\s*[:：]|[A-Z]\d{1,2}\s*[:：])|[（(]\s*[A-Z]\d{1,2}\s*[:：]|保持原来的|原来是|之前是/,
    text: '改动记录、需求编号写进了注释（`-- 新增：`、`A2：`、「原来是…」）：这些进提交说明，不进代码。',
  },
  {
    kind: 'banner',
    re: /^\s*-{6,}\s*$|^\s*--\s*[=*#~]{4,}/,
    text: '横幅分隔线：不用横幅分段，按文件结构顺序排就行。',
  },
  {
    kind: 'dead-code',
    re: /^\s*--(?!-)\s*(?:local\s+[A-Za-z_]|self[.:][A-Za-z_]\w*\s*[(=]|return\s+\S|if\s.+\sthen\s*$|for\s.+\sdo\s*$|end\s*\)?\s*$|[A-Za-z_][\w.:]*\([^)]*\)\s*$)/,
    text: '注释掉的旧代码：直接删掉，版本库里有。',
  },
]

/** 函数内不该有的注释：步骤编号、改动记录、横幅、注释掉的代码 */
function noiseComments({ added }: StyleCheckInput): StyleFinding[] {
  const hit = new Set<string>()
  for (const l of added) if (isNote(l)) for (const n of NOISE) if (n.re.test(l)) hit.add(n.kind)
  return NOISE.filter((n) => hit.has(n.kind)).map((n) => ({ key: n.kind, text: n.text }))
}

/** 新增的行里注释占比太高（注解不算）：多半在复述代码 */
const RATIO = 0.3
const RATIO_MIN_LINES = 15

function commentRatio({ added }: StyleCheckInput): StyleFinding[] {
  const lines = added.filter((l) => l.trim() !== '' && !ANNOTATION.test(l))
  if (lines.length < RATIO_MIN_LINES) return []
  const notes = lines.filter(isNote).length
  if (notes / lines.length <= RATIO) return []
  return one(
    'ratio',
    `新加的 ${lines.length} 行里注释有 ${notes} 行：函数内只留代码看不出的原因（约束、时序、坑），复述代码的删掉；注释多到要解释状态组合时，先把状态理清。`,
  )
}

/** 函数一进来就打的普通日志（入口日志）；LogWarn / LogError 是失败分支，不算 */
const PLAIN_LOG = /(?:^|[.:\s])(?:Log|LogInfo|LogDebug|Info|Debug|print)\s*\(/

function entryLogs({ added }: StyleCheckInput): StyleFinding[] {
  const names: string[] = []
  added.forEach((line, i) => {
    const name = fnName(line)
    if (!name) return
    const next = added.slice(i + 1).find(isCode)
    if (next && PLAIN_LOG.test(next) && !/Log(?:Warn|Error)\s*\(/.test(next)) names.push(name)
  })
  return merged(
    'entry-log',
    names,
    (list) => `${list} 一进来就打日志：不打入口日志，只在失败分支、重要状态切换、关键结果处打。`,
  )
}

/** 布尔成员太多：互斥的阶段该用一个状态字段 */
const MAX_BOOLS = 5

function boolFlags({ added, before }: StyleCheckInput): StyleFinding[] {
  const names = (text: string) => new Set([...text.matchAll(/\bself\.(b[A-Z]\w*)\s*=(?!=)/g)].map((m) => m[1]!))
  const old = names(before)
  const fresh = [...names(added.filter(isCode).join('\n'))].filter((n) => !old.has(n))
  const total = old.size + fresh.length
  if (!fresh.length || total <= MAX_BOOLS) return []
  return one(
    'bools',
    `文件里已有 ${total} 个 \`bXxx\` 布尔成员（这次加了 ${fresh
      .slice(0, 5)
      .map((n) => `\`${n}\``)
      .join(
        '、',
      )}${fresh.length > 5 ? ' 等' : ''}）：互斥的阶段改成一个状态字段（\`---@enum\` 定义取值），不用几个布尔量拼。`,
  )
}

/** Tick / 每帧回调里新建 table 或闭包 */
const TICK_FN = /(?:Tick|OnFrame|Update)$/
const ALLOC = /(?:=|\(|,|return)\s*\{|\bfunction\s*\(/

function tickAlloc({ added }: StyleCheckInput): StyleFinding[] {
  const out = new Set<string>()
  let cur = ''
  for (const l of added) {
    const name = fnName(l)
    if (name) {
      cur = TICK_FN.test(shortName(name)) ? shortName(name) : ''
      continue
    }
    if (cur && isCode(l) && ALLOC.test(l)) out.add(cur)
  }
  return merged(
    'tick',
    [...out],
    (list) =>
      `${list} 每帧都会跑，里面不新建 table / 闭包：挪到构造里建一次复用；等结果的用回调或事件，不在 Tick 里轮询。`,
  )
}

/** 被拆成续行的日志调用和条件 */
function wrapped({ added }: StyleCheckInput): StyleFinding[] {
  const out: StyleFinding[] = []
  if (added.some((l) => isCode(l) && /\bLog\w*\s*\(\s*$/.test(l)))
    out.push({ key: 'log-wrap', text: '日志调用被拆成了几行：`Log…(` 之后不换行，整条写一行。' })
  if (added.some((l) => isCode(l) && /^\s*(?:or|and)\s/.test(l)))
    out.push({
      key: 'cond-wrap',
      text: '条件被拆成续行（下一行以 `or` / `and` 开头）：整条写一行，太复杂就提成命名清楚的局部变量。',
    })
  return out
}

/** 函数里 require、文件顶层不带 local 的赋值（全局变量） */
function moduleShape({ added, before }: StyleCheckInput): StyleFinding[] {
  const out: StyleFinding[] = []
  if (added.some((l) => isCode(l) && /^\s+/.test(l) && /\brequire\s*\(/.test(l)))
    out.push({ key: 'require', text: '`require` 写在了函数里：挪到文件顶部存成 `local`。' })
  const all = `${before}\n${added.join('\n')}`
  const locals = new Set([...all.matchAll(/\blocal\s+(?:function\s+)?([A-Za-z_]\w*)/g)].map((m) => m[1]!))
  const globals = new Set<string>()
  for (const l of added) {
    const m = /^([A-Za-z_]\w*)\s*=(?!=)/.exec(l)
    if (m && !locals.has(m[1]!)) globals.add(m[1]!)
  }
  for (const g of globals)
    out.push({ key: `global:${g}`, text: `\`${g}\` 在文件顶层赋值却没有 \`local\`：会变成全局变量，加 \`local\`。` })
  return out
}

export const LUA_STYLE_CHECKS: StyleCheck[] = [
  { id: 'lua-fields', skill: SKILL, file: LUA, run: undeclaredFields },
  { id: 'lua-doc', skill: SKILL, file: LUA, run: longDocs },
  { id: 'lua-noise', skill: SKILL, file: LUA, run: noiseComments },
  { id: 'lua-ratio', skill: SKILL, file: LUA, run: commentRatio },
  { id: 'lua-entry-log', skill: SKILL, file: LUA, run: entryLogs },
  { id: 'lua-bools', skill: SKILL, file: LUA, run: boolFlags },
  { id: 'lua-tick', skill: SKILL, file: LUA, run: tickAlloc },
  { id: 'lua-wrap', skill: SKILL, file: LUA, run: wrapped },
  { id: 'lua-module', skill: SKILL, file: LUA, run: moduleShape },
]
