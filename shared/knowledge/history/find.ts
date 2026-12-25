/**
 * 看一个对话：提示词，和把模型的回答对着原始记录核一遍。
 * 模型写错编号、编原话、写没碰过的文件都出现过，这里能机械核对的全核对，对不上的那一项丢掉，不拿来当教训
 */
import { extractJson } from '../../assist.ts'
import { EXPERIENCE_KINDS } from '../../experience.ts'
import { t } from '../../i18n.ts'
import { lessonMatches } from '../../lessons.ts'
import { normPath } from '../../text-match/index.ts'
import { FIND_HEAD } from './heads.ts'
import type { HistoryMaterial, HistoryWord } from './material.ts'
import { KEYWORD_MAX, oneEach, type HistoryItem, type HistoryKind, type HistoryQuote } from './types.ts'

/** 模型能归的五类；「已经写了」要对着说明文件和技能看，在最后整理时才判 */
const FOUND_KINDS: readonly HistoryKind[] = ['rule', 'place', 'fact', 'panel', 'once']
/** 一段对话最多写几条（写在提示词里）；真写多了也收，多到 PART_CAP 才截，免得悄悄丢掉后面最近说的 */
export const PART_ITEMS = 15
const PART_CAP = 40

/** 说明在前、对话在后：几十次调用的开头一样，供应商的前缀缓存能命中，便宜不少 */
export function findPrompt(o: {
  title: string
  text: string
  part: number
  parts: number
  /** 这个项目就是面板自己的源代码：用户说面板哪里不对，说的正是要做的东西 */
  panelSource?: boolean
}): string {
  return `${FIND_HEAD}找出用户在纠正 Agent、讲明「以后都要这样」、或者告诉它项目里是怎么回事的地方，每件事写一条，最多 ${PART_ITEMS} 条，超过的留说得最重、最近说的。不要用任何工具，只根据下面的记录回答。

## 哪些算
- 用户说做错了、漏了、不该这样、怎么又这样、说过好几次了，或者让 Agent 改掉它刚做好的。
- 用户讲了一条规矩、一个取舍、一处该是什么样子，第一次提要求时讲的也算。
- 用户告诉 Agent 东西在哪、叫什么、怎么跑、项目里是怎么回事。
- 提问、闲聊、报新的 Bug、交代下一件事、「继续」「好」「可以」不算。拿不准算不算的，不写。

## 怎么写
- 只看用户的原话（[w1] 这样带编号的）。用户没说过的不写：不从 Agent 做的事里总结规矩，不替用户往外引申。
- 同一件事说了几次只写一条，words 里写上每一句的编号。前后说法变了的，按最后说的写。
- title 一句话写清以后该怎么做，40 字以内，别人没看过这个对话也看得懂。rule 写具体怎么做、什么情况下、不要做什么，150 字以内，没有更多可说的就留空。
- 文件名、命令直接写，不加反引号。

## 归到哪一类（kind）
- rule：换一个文件、换一件事也要照做的规矩。
- place：只管某一处的（这个按钮放右边、这张表默认折叠）。paths 必须写这一处的文件，title 里写明是哪一处。
- fact：东西在哪、叫什么、怎么跑、这个项目里是怎么回事。
- panel：不是 Agent 做错，是管着它的面板、工具、测试环境有毛病（检查误拦、工具没反应、推来的消息不该推）。记录里「面板推来」的是面板写的；用户怪的是 Agent 没做到的（「每次都要催了才提交」），仍按 rule 写。who 写是哪里的毛病，例如「面板的收尾检查」。${
    o.panelSource
      ? '\n  注意：这个项目就是面板自己的源代码。用户说面板的界面、检查、推送该怎么改，说的是要做的东西，按 rule、place、fact 写，不写 panel。'
      : ''
  }
- once：用户在纠正，但只管这一次（这个版本先不发、这次先用另一个办法）。

## paths 和 commands
- paths：这条规矩管哪些文件，照记录里出现过的写，可以写到目录（目录以 / 结尾）。带「…」的是省略过的，连「…」照抄。哪儿都适用的留空，不要硬写。
- commands：只在跑某个命令时才用得上的写那个命令（记录里出现过的），其余留空。

## 输出
只输出一个 JSON 代码块，没有就输出空数组：
\`\`\`json
{"items": [
  {"kind": "rule", "words": ["w3", "w7"], "quote": "函数参数别换行，说过几次了", "title": "函数声明的参数写在一行，不要一个参数一行", "rule": "声明和定义都是，超过 8 个参数才换行。", "paths": ["Source/"], "commands": []},
  {"kind": "fact", "words": ["w5"], "quote": "掉落表在 DataTables 下面", "title": "掉落表在 Content/DataTables", "rule": "", "paths": ["Content/DataTables/"], "commands": [], "expKind": "locate", "keywords": ["掉落表", "配表"]},
  {"kind": "panel", "words": ["w9"], "quote": "怎么又让我测一遍", "title": "收尾检查反复要求重测", "rule": "", "paths": [], "commands": [], "who": "面板的收尾检查"}
]}
\`\`\`
quote 照抄那句原话里最要紧的一截，一个字不改。expKind 和 keywords 只有 fact 要写，expKind 是 ${EXPERIENCE_KINDS.join(' / ')} 之一。

## 对话记录
对话标题：${o.title || '（没有）'}${o.parts > 1 ? `（记录太长，分成 ${o.parts} 段，这是第 ${o.part} 段）` : ''}
括号里是两句话之间发生的事。

${o.text}`
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const strs = (v: unknown) => (Array.isArray(v) ? v.map(str).filter(Boolean) : [])
/** 反引号里的会被当成命令去匹配（shared/knowledge/push.ts 的 lessonCommands），代码名写进去就成了误推 */
const plain = (s: string) => s.replaceAll('`', '')
const flat = (s: string) => s.replace(/\s+/g, '')

/** 给人看的那一截原话最多多少字 */
const QUOTE_MAX = 160

/** 模型抄的那一截真的在原话里就用它，不在（改了字、拼了两句）就用整句 */
function quoteOf(w: HistoryWord, said: string, title: string): HistoryQuote {
  const own = said.length >= 2 && flat(w.text).includes(flat(said)) ? said : w.text
  const text = own.replace(/\s+/g, ' ').trim()
  return {
    task: w.task,
    title,
    msg: w.msg,
    at: w.at,
    text: text.length > QUOTE_MAX ? `${text.slice(0, QUOTE_MAX)}…` : text,
  }
}

/** 材料里省略过的路径（./material.ts 的 shortPath）对回原来的文件 */
function fullPaths(p: string, all: string[]): string[] {
  const m = /^(.*?)(?:…|\.{3})(?:\/(.*))?$/.exec(p)
  if (!m) return [p]
  // 只写到省略号的是目录：用省略号前面那几层
  return m[2] ? all.filter((f) => f.startsWith(m[1]) && f.endsWith(`/${m[2]}`)).slice(0, 3) : [normPath(m[1])]
}

/**
 * 这条规矩管的文件：至少盖得住一个对话里真的碰过的文件（和推送教训时同一套匹配），凭空写的去掉。
 * Codex 读文件、搜代码走的是命令，不算「读过」：路径（去掉通配符以后）在跑过的命令、用户的话里出现过的也算
 */
export function knownPaths(paths: string[], files: Set<string>, seen = ''): string[] {
  const all = [...files]
  const text = seen.replaceAll('\\', '/').toLowerCase()
  const named = (p: string) => {
    const dir = p.split('*')[0].replace(/\/$/, '').toLowerCase()
    return dir.length >= 4 && text.includes(dir)
  }
  return [...new Set(paths.map(normPath).filter(Boolean))]
    .flatMap((p) => fullPaths(p, all))
    .filter((p) => !!p && p !== '**' && p.length <= 200 && (lessonMatches({ paths: [p] }, all) || named(p)))
    .slice(0, 8)
}

const words = (c: string) => c.toLowerCase().split(/\s+/).filter(Boolean)

/** 命令：对话里真的跑过（几个词连着对得上就算），或者用户自己写在话里的。材料里截过的，去掉最后那半个词再比 */
export function knownCommands(commands: string[], ran: string[], said: string): string[] {
  const runs = ran.map((c) => ` ${words(c).join(' ')} `)
  return [
    ...new Set(
      commands.map((c) =>
        plain(c)
          .replace(/\s*\S*…$/, '')
          .trim(),
      ),
    ),
  ]
    .filter((c) => {
      const w = words(c)
      return (
        w.length > 0 && (runs.some((r) => r.includes(` ${w.join(' ')} `)) || said.toLowerCase().includes(w.join(' ')))
      )
    })
    .slice(0, 5)
}

/** 模型写的编号：常见的几种写法都认（"w1"、1、"W1"、"[w1]"、"w1, w3"） */
const keysOf = (v: unknown): string[] => [
  ...new Set(
    (Array.isArray(v) ? v : [v])
      .flatMap((x) => String(x ?? '').split(/[\s,，、[\]]+/))
      .filter(Boolean)
      .map((k) => (/^\d+$/.test(k) ? `w${k}` : k.toLowerCase())),
  ),
]

export interface FoundPart {
  items: Omit<HistoryItem, 'id'>[]
  /** 写得太多、没收的有几条（写进作业日志） */
  over: number
  error?: string
}

/** 核对模型的回答。title 是顶层对话的标题；回答读不懂时 error 写原因（会显示给用户） */
export function parseFound(
  text: string,
  o: { title: string; words: HistoryWord[]; material: Pick<HistoryMaterial, 'files' | 'commands'> },
): FoundPart {
  const j = extractJson(text)
  const raw = (j.json as { items?: unknown } | undefined)?.items
  if (!Array.isArray(raw)) return { items: [], over: 0, error: j.error ?? t('JSON 里没有 items 数组') }
  const byKey = new Map(o.words.map((w) => [w.key, w]))
  const items: FoundPart['items'] = []
  let lost = 0
  for (const x of (raw as Record<string, unknown>[]).slice(0, PART_CAP)) {
    const said = keysOf(x?.words).flatMap((k) => byKey.get(k) ?? [])
    if (!said.length) lost++
    const item = said.length && itemOf(x, said, o)
    if (item) items.push(item)
  }
  // 一条都对不上原话：是编号写错了，不是没找到。当成没找到的话，这个对话就再也不会看了
  if (!items.length && lost) return { items, over: 0, error: t('模型写的原话编号都对不上') }
  return { items, over: Math.max(0, raw.length - PART_CAP) }
}

function itemOf(
  x: Record<string, unknown>,
  said: HistoryWord[],
  o: Parameters<typeof parseFound>[1],
): FoundPart['items'][number] | undefined {
  let kind = str(x.kind) as HistoryKind
  const title = plain(str(x.title)).slice(0, 120)
  if (!title || !FOUND_KINDS.includes(kind)) return
  const all = said.map((w) => w.text).join('\n')
  const wrote = strs(x.paths)
  let paths = knownPaths(wrote, o.material.files, [...o.material.commands, all].join('\n'))
  // 只管一处的没写对文件：用说完这句 Agent 改的那几个。还是找不到就不能记——没有文件的教训每个新对话都会带上
  if (kind === 'place' && !paths.length) paths = (said.at(-1)?.near ?? []).slice(0, 3)
  if (kind === 'place' && !paths.length) kind = 'once'
  const wroteCommands = kind === 'rule' || kind === 'place' ? strs(x.commands) : []
  const commands = knownCommands(wroteCommands, o.material.commands, all)
  // 写了范围、却一个都没核对上：不能当成「哪儿都适用」，留着原来写的给用户看
  const scope = [...wrote, ...wroteCommands].map(plain)
  const lost = kind === 'rule' && !paths.length && !commands.length && scope.length > 0
  return {
    kind,
    title,
    rule: plain(str(x.rule)).slice(0, 600),
    quotes: oneEach(said.map((w) => quoteOf(w, str(x.quote), o.title))),
    paths,
    ...(lost && { lost: scope.slice(0, 5).map((p) => p.slice(0, 120)) }),
    commands,
    expKind: EXPERIENCE_KINDS.find((k) => k === str(x.expKind)) ?? 'locate',
    keywords: strs(x.keywords)
      .filter((k) => k.length <= KEYWORD_MAX)
      .slice(0, 8),
    who: str(x.who).slice(0, 60),
    state: 'new',
    sorted: false,
  }
}
