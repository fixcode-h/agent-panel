/**
 * 最后的整理：一个对话一个对话看的时候互相看不见，同一件事说过五次就有五条。这里把新找到的合到一起，
 * 和以前找到的、说明文件和技能里写着的对一遍，前后说反了的留新的。
 * 谁和谁是一件事由模型判，合并、先后、归类由面板按日期做
 */
import { extractJson } from '../../assist.ts'
import { t } from '../../i18n.ts'
import { SORT_HEAD } from './heads.ts'
import { HISTORY_KINDS, oneEach, RECORDABLE, type HistoryItem, type HistoryQuote } from './types.ts'
import { writtenIndex, type Written } from './written.ts'

/** 一次整理多少条新找到的：再多模型会漏看 */
export const SORT_BATCH = 50
/** 以前找到的最多带多少条：找过很多次以后有几百条，全带上又贵、模型又看不过来 */
export const SORT_OLD = 60

/** 只管那一次的不用整理：不记，也没有「又说了一次」 */
export const sortable = (i: HistoryItem) => i.kind !== 'once'

const lastQuote = (i: Pick<HistoryItem, 'quotes'>): HistoryQuote => i.quotes.at(-1)!
/** 最后一次说这件事是什么时候 */
export const lastSaid = (i: Pick<HistoryItem, 'quotes'>) => lastQuote(i).at

/** 给模型看的、拿来比像不像的：标题、说明和最后那句原话 */
export const itemText = (i: HistoryItem) => [i.title, i.rule, lastQuote(i).text].join(' ')

/** 以前找到的带哪些：不多就全带；多了只带和这一批新的用词像的 */
export function oldFor(fresh: HistoryItem[], old: HistoryItem[]): HistoryItem[] {
  if (old.length <= SORT_OLD) return old
  const like = writtenIndex(old.map((i) => ({ label: i.id, text: itemText(i) })))
  const hits = fresh.map((i) => like(itemText(i), 5).map((w) => w.label))
  // 先拿每条新的最像的那一条，再拿第二像的：不能让名额全给了前面几条
  const ranked = new Set([0, 1, 2, 3, 4].flatMap((n) => hits.flatMap((h) => h[n] ?? [])))
  const ids = new Set([...ranked].slice(0, SORT_OLD))
  return old.filter((i) => ids.has(i.id))
}

export interface SortInput {
  /** 这次新找到、还没整理的 */
  fresh: HistoryItem[]
  /** 以前整理过的：用来认「又说了一次」，记错了的也在里面 */
  old: HistoryItem[]
  /** 每条新的最像的几段（./written.ts），键是条目 id */
  written: Map<string, Written[]>
}

/** 给模型看的编号：N 新的、E 以前的、R 写着的 */
function numbered(o: SortInput) {
  const texts: Written[] = []
  for (const i of o.fresh)
    for (const w of o.written.get(i.id) ?? [])
      if (!texts.some((x) => x.text === w.text && x.label === w.label)) texts.push(w)
  return {
    items: new Map<string, HistoryItem>([
      ...o.fresh.map((i, n) => [`N${n + 1}`, i] as const),
      ...o.old.map((i, n) => [`E${n + 1}`, i] as const),
    ]),
    texts: new Map<string, Written>(texts.map((w, n) => [`R${n + 1}`, w])),
  }
}

/** 管多宽：不写清楚的话，「所有表格都这样」会被并进「这张表这样」里 */
const KIND: Record<(typeof HISTORY_KINDS)[number], string> = {
  rule: '通用规矩',
  place: '只管一处',
  fact: '项目事实',
  known: '别处已写着',
  panel: '工具的毛病',
  once: '只管那一次',
}

const itemLine = (key: string, i: HistoryItem) =>
  [
    `- ${key}｜${lastSaid(i).slice(0, 10)}｜${KIND[i.kind]}｜${i.title}`,
    i.rule && `｜${i.rule.slice(0, 160)}`,
    i.paths.length ? `｜文件：${i.paths.slice(0, 3).join('、')}` : '',
    `｜原话：「${lastQuote(i).text.slice(0, 80)}」`,
  ]
    .filter(Boolean)
    .join('')

export function sortPrompt(o: SortInput): string {
  const { items, texts } = numbered(o)
  const rows = (p: string) => [...items].filter(([k]) => k.startsWith(p)).map(([k, i]) => itemLine(k, i))
  const old = rows('E')
  return `${SORT_HEAD}N 开头的是这次新找到的，E 开头的是以前找到的，R 开头的是项目的说明文件、技能、已有教训里写着的原文。
逐条看 N，回答下面四件事，没有的留空。不要用任何工具，只根据下面的内容回答。

- same：和哪一条 N 或 E 说的是同一件事，两条能互相代替，管的范围也一样。一条管得宽、一条只管某一处的不算；只是话题相近、要求不一样的不算。
- opposite：和哪一条 N 或 E 说的正好相反，照这条做就做不到那条。只是给某一处开的例外不算。
- known：哪一段 R 已经写了这个要求，照着那段做就够了。只是提到同一个东西、没提这个要求的不算。
- against：哪一段 R 写的和它正好相反。

## 新找到的
${rows('N').join('\n')}

## 以前找到的
${old.length ? old.join('\n') : '（没有）'}

## 写着的原文
${texts.size ? [...texts].map(([k, w]) => `- ${k}｜${w.label}｜${w.text}`).join('\n') : '（没有）'}

## 输出
只输出一个 JSON 代码块，四样都空的不用写：
\`\`\`json
{"items": [{"id": "N1", "same": "E3", "opposite": "", "known": "", "against": ""}, {"id": "N4", "same": "", "opposite": "N2", "known": "R5", "against": ""}]}
\`\`\``
}

/** 把几条说的同一件事合成一条：留 keep 的写法，原话、文件、命令取并集 */
function merge(keep: HistoryItem, rest: HistoryItem[]): HistoryItem {
  const others = [...rest].sort((a, b) => (lastSaid(a) < lastSaid(b) ? -1 : 1))
  const all = [keep, ...others]
  // 有的说的时候文件还在、有的说的是已经挪走的：只留还在的
  const alive = all.filter((i) => i.paths.length && !i.gone)
  const { gone, lost, opposite, ...kept } = keep
  const quotes = oneEach(all.flatMap((i) => i.quotes))
  // 用户自己改过文件范围的不再往里加
  const wide = (xs: string[][], max: number) => (keep.edited ? xs[0] : [...new Set(xs.flat())].slice(0, max))
  // 有一次说的是哪儿都适用（文件、命令都没写），说明这条规矩不只管那几处；只管一处的不放宽，范围没核对上的不算「哪儿都适用」
  const everywhere =
    keep.kind === 'rule' && !keep.edited && all.some((i) => !i.paths.length && !i.commands.length && !i.lost)
  const paths = everywhere
    ? []
    : wide(
        (alive.length && !keep.edited ? alive : all).map((i) => i.paths),
        8,
      )
  const commands = everywhere
    ? []
    : wide(
        all.map((i) => i.commands),
        5,
      )
  return {
    ...kept,
    ...(gone && (keep.edited || (!alive.length && !everywhere)) && { gone }),
    ...(lost && !everywhere && !paths.length && !commands.length && { lost }),
    // 改口又改回来的：这件事最后一次说在相反那句之后，就不再是旧说法
    ...(opposite && opposite.at > quotes.at(-1)!.at && { opposite }),
    // 留下的那条常常只有一句标题（「怎么又没提示」），具体怎么做写在以前说的那条里：别丢
    rule: keep.rule || keep.edited ? keep.rule : (others.filter((i) => i.rule).at(-1)?.rule ?? ''),
    quotes,
    paths,
    commands,
  }
}

/**
 * 两条归到不同类的不合：较早的「所有表格都这样」并进后来的「这张表这样」，通用的规矩就没了。
 * 以前归到「别处写着了」的、用户已经处理过的照样把新说的收进去，不然同一句话又冒出来一次；
 * 只有管得宽的不进用户处理过的「只管一处」：他记下、去掉的是那一处，不是这条通用的
 */
const canJoin = (item: HistoryItem, to: HistoryItem) =>
  item.kind === to.kind ||
  to.kind === 'known' ||
  ((to.state !== 'new' || !!to.edited) && !(item.kind === 'rule' && to.kind === 'place'))

/** 按模型的回答整理；回答读不懂时原样返回并写明原因，条目仍算没整理过 */
export function applySort(text: string, o: SortInput): { items: HistoryItem[]; error?: string } {
  const j = extractJson(text)
  const raw = (j.json as { items?: unknown } | undefined)?.items
  if (!Array.isArray(raw)) return { items: [...o.old, ...o.fresh], error: j.error ?? t('JSON 里没有 items 数组') }
  const { items, texts } = numbered(o)
  const answers = (raw as Record<string, unknown>[]).flatMap((x) => {
    const at = (k: string) => String(x?.[k] ?? '').trim()
    const item = at('id').startsWith('N') ? items.get(at('id')) : undefined
    return item
      ? [
          {
            item,
            same: items.get(at('same')),
            opposite: items.get(at('opposite')),
            known: at('known'),
            against: at('against'),
          },
        ]
      : []
  })

  // 同一件事的归到一组：以前的在组里就以它为准（用户可能已经记下、改过、说过记错了），都是新的留最后说的那条
  const group = new Map<string, string>()
  const root = (id: string): string => (group.has(id) ? root(group.get(id)!) : id)
  for (const a of answers)
    if (a.same && a.same !== a.item && canJoin(a.item, a.same) && root(a.same.id) !== root(a.item.id))
      group.set(root(a.item.id), root(a.same.id))
  const groups = new Map<string, HistoryItem[]>()
  for (const i of [...o.old, ...o.fresh]) groups.set(root(i.id), [...(groups.get(root(i.id)) ?? []), i])
  const oldIds = new Set(o.old.map((i) => i.id))
  const kept = new Map<string, HistoryItem>()
  const at = new Map<string, string>()
  for (const list of groups.values()) {
    const olds = list.filter((i) => oldIds.has(i.id))
    const keep = olds[0] ?? [...list].sort((a, b) => (lastSaid(a) < lastSaid(b) ? 1 : -1))[0]
    // 两条以前的被连到一起的不合：它们各自可能已经记下了，合了就对不上记下的那条教训
    const rest = list.filter((i) => i !== keep && !oldIds.has(i.id))
    for (const i of [keep, ...rest]) at.set(i.id, keep.id)
    kept.set(keep.id, merge(keep, rest))
    for (const i of olds.slice(1)) {
      at.set(i.id, i.id)
      kept.set(i.id, { ...i })
    }
  }
  const of = (i: HistoryItem) => kept.get(at.get(i.id)!)!

  for (const a of answers) {
    const me = of(a.item)
    const known = texts.get(a.known)
    // 以前的已经归过类、用户也看过了，新合进来的一句不改它的归类
    if (known && !oldIds.has(me.id) && RECORDABLE.includes(me.kind)) Object.assign(me, { kind: 'known', known })
    const against = texts.get(a.against)
    if (against && !known) me.against = against
    const other = a.opposite && of(a.opposite)
    if (!other || other === me) continue
    const [older, newer] = lastSaid(me) < lastSaid(other) ? [me, other] : [other, me]
    older.opposite = lastQuote(newer)
  }
  return { items: [...kept.values()].map((i) => ({ ...i, sorted: true })) }
}
