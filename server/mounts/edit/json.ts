/**
 * 按原文改 JSON 配置文件（ADR 0113）：只插入、拿掉面板自己的键和数组项，别的一个字不动——缩进、换行、键的顺序、
 * 结尾有没有换行都照旧，卸下后才能和挂载前逐字相同。整份 JSON.stringify 写回去做不到这一点。
 *
 * 全是纯函数，不碰文件：服务端（../pointers/）和不依赖面板的清理脚本（../unmount-cli.ts）用同一份
 */
import { isDeepStrictEqual } from 'node:util'
import { newlineOf } from '../../../shared/mounts/cut.ts'
import { FileError } from './errors.ts'

interface Item {
  /** 数组项从值开始；对象的键从键名的引号开始 */
  start: number
  end: number
  key?: string
  node: Node
}
interface Node {
  start: number
  end: number
  type: 'object' | 'array' | 'value'
  items: Item[]
}

type Path = readonly string[]
/** 原来就在、但是空的上级（path 为空是整个文件）里面的原文：撤完又空了照原样写回去 */
export interface Blank {
  path: string[]
  text: string
}
/** 写一处时记下来的东西：跟着新建的上级、原来空着的上级 */
export interface JsonTrace {
  made: string[][]
  blank: Blank[]
}

/** 整份读成对象；不是合法的 JSON 对象就抛错（写回去会把用户的其他配置弄丢，宁可不动） */
export function parseJson(text: string): Record<string, unknown> {
  const body = text.replace(/^\ufeff/, '')
  if (!body.trim()) return {}
  let v: unknown
  try {
    v = JSON.parse(body)
  } catch (e) {
    throw new FileError('unreadable', (e as Error).message)
  }
  if (!v || typeof v !== 'object' || Array.isArray(v))
    throw new FileError('unreadable', 'the top level is not an object')
  return v as Record<string, unknown>
}

/** 每个对象、数组和它的子项在原文里的位置。只对 parseJson 读得通的原文调，所以不再检查语法 */
function scan(text: string): Node {
  let i = text.startsWith('\ufeff') ? 1 : 0
  const ws = () => {
    while (/\s/.test(text[i] ?? '')) i++
  }
  const str = () => {
    const from = i++
    while (text[i] !== '"') i += text[i] === '\\' ? 2 : 1
    return JSON.parse(text.slice(from, ++i)) as string
  }
  const node = (): Node => {
    const start = i
    const open = text[i]
    if (open === '{' || open === '[') {
      i++
      const items: Item[] = []
      for (ws(); text[i] !== '}' && text[i] !== ']'; ws()) {
        if (text[i] === ',') {
          i++
          continue
        }
        const from = i
        let key: string | undefined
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

// 同一个键写了两遍时以后面的为准（JSON.parse 也是）
const childOf = (n: Node, key: string) =>
  n.type === 'object' ? n.items.filter((it) => it.key === key).at(-1) : undefined

function find(root: Node, path: Path): Node | undefined {
  let n: Node | undefined = root
  for (const k of path) n = n && childOf(n, k)?.node
  return n
}

const at = (root: unknown, path: Path): unknown =>
  path.reduce<unknown>(
    (v, k) =>
      v && typeof v === 'object' && !Array.isArray(v) && Object.hasOwn(v, k)
        ? (v as Record<string, unknown>)[k]
        : undefined,
    root,
  )
/** 键路径上现在的值；没有为 undefined */
export const jsonAt = (text: string, path: Path) => at(parseJson(text), path)

/** 这份文件的排版：缩进一层多少、换行、冒号后面空不空、要不要一行一个 */
function styleOf(text: string, root: Node) {
  const nl = newlineOf(text)
  const first = root.items[0]
  const lead = first && /\n([ \t]+)$/.exec(text.slice(root.start, first.start))?.[1]
  const colon = first && /^\s*:(\s*)/.exec(text.slice(first.start + JSON.stringify(first.key).length))?.[1]
  // 整份写在一行里的照样写一行；空文件、空对象按平常的两格缩进
  const lines = !first || /\n/.test(text.slice(root.start, root.end))
  return { nl, unit: lead ?? '  ', colon: first && !lines ? (colon ?? ' ') : ' ', lines }
}
type Style = ReturnType<typeof styleOf>

/** 这个位置所在那一行的缩进 */
const indentAt = (text: string, pos: number) =>
  /^[ \t]*/.exec(text.slice(text.lastIndexOf('\n', pos - 1) + 1).replace(/^\ufeff/, ''))![0]

function render(v: unknown, s: Style, indent: string, inline: boolean) {
  if (!inline) return JSON.stringify(v, null, s.unit).replaceAll('\n', s.nl + indent)
  const flat = (x: unknown): string =>
    Array.isArray(x)
      ? `[${x.map(flat).join(`,${s.colon}`)}]`
      : x && typeof x === 'object'
        ? `{${Object.entries(x)
            .map(([k, y]) => `${JSON.stringify(k)}:${s.colon}${flat(y)}`)
            .join(`,${s.colon}`)}}`
        : JSON.stringify(x)
  return flat(v)
}

/** 在一个对象或数组的最后加一项 */
function append(text: string, box: Node, path: Path, s: Style, key: string | undefined, value: unknown) {
  const put = (from: number, to: number, mid: string) => text.slice(0, from) + mid + text.slice(to)
  const last = box.items.at(-1)
  const own = (indent: string, inline: boolean) =>
    (key === undefined ? '' : `${JSON.stringify(key)}:${inline ? s.colon : ' '}`) + render(value, s, indent, inline)
  if (last) {
    // 跟着已有的几项排：一行一个的接着换行，写在一行里的接在后面
    const lead = /\n([ \t]*)$/.exec(text.slice(box.start, box.items[0].start))
    if (lead) return { text: put(last.end, last.end, `,${s.nl}${lead[1]}${own(lead[1], false)}`), blank: [] as Blank[] }
    const gap = box.items.length > 1 ? text.slice(box.items.at(-2)!.end, last.start).replace(/^\s*,/, '') : s.colon
    return { text: put(last.end, last.end, `,${/\S|\n/.test(gap) ? ' ' : gap}${own('', true)}`), blank: [] }
  }
  // 空的：里面的原文记下来（整个文件就是一个空对象时记整份），撤完照原样写回去
  const blank = [{ path: [...path], text: path.length ? text.slice(box.start + 1, box.end - 1) : text }]
  if (!s.lines) return { text: put(box.start + 1, box.end - 1, own('', true)), blank }
  const outer = indentAt(text, box.start)
  const inner = outer + s.unit
  return { text: put(box.start + 1, box.end - 1, `${s.nl}${inner}${own(inner, false)}${s.nl}${outer}`), blank }
}

/** 沿路径往下走到最深的、已经有的那一层 */
function deepest(root: Node, path: Path) {
  let box = root
  let depth = 0
  for (; depth < path.length; depth++) {
    const next = childOf(box, path[depth])
    if (!next) break
    box = next.node
  }
  return { box, depth }
}

const wrap = (keys: Path, v: unknown) => keys.reduceRight<unknown>((x, k) => ({ [k]: x }), v)

/** 路径上 from..to 这几层是一起新建的 */
const madeOf = (path: Path, from: number, to: number) =>
  Array.from({ length: Math.max(0, to - from) }, (_, i) => path.slice(0, from + i + 1))

/** 空白文件当成一个空对象来改；撤完要整份写回去，所以原文另外记 */
const seed = (text: string) => (text.replace(/^\ufeff/, '').trim() ? undefined : `{}${newlineOf(text)}`)

function start(text: string): { text: string; root: Node; style: Style; whole: Blank[] } {
  parseJson(text)
  const body = seed(text) ?? text
  const root = scan(body)
  return { text: body, root, style: styleOf(body, root), whole: body === text ? [] : [{ path: [], text }] }
}

const wrongShape = (path: Path) => new FileError('shape', path.join('.'))
/** 空白文件的原文优先于「空对象」那份 */
const mergeBlank = (whole: Blank[], blank: Blank[]) => (whole.length ? whole : blank)

/** 设一个键；已经有这个键就在原位换掉值（调用方先问过能不能换） */
export function setJsonKey(text: string, path: Path, value: unknown): { text: string } & JsonTrace {
  const s = start(text)
  const now = find(s.root, path)
  if (now) {
    // 原来写在一行里的照样写一行
    const inline = !s.style.lines || (now.items.length > 0 && !s.text.slice(now.start, now.end).includes('\n'))
    const mid = render(value, s.style, indentAt(s.text, now.start), inline)
    return { text: s.text.slice(0, now.start) + mid + s.text.slice(now.end), made: [], blank: [] }
  }
  const { box, depth } = deepest(s.root, path)
  if (box.type !== 'object') throw wrongShape(path.slice(0, depth))
  const r = append(s.text, box, path.slice(0, depth), s.style, path[depth], wrap(path.slice(depth + 1), value))
  return { text: r.text, made: madeOf(path, depth, path.length - 1), blank: mergeBlank(s.whole, r.blank) }
}

/** 往数组里加一项（没有这个数组就新建）；已经有一样的返回原文，added 为 false：那是用户自己加的，不归面板撤 */
export function addJsonItem(text: string, path: Path, value: unknown): { text: string; added: boolean } & JsonTrace {
  const have = jsonAt(text, path)
  if (Array.isArray(have) && have.some((x) => isDeepStrictEqual(x, value)))
    return { text, added: false, made: [], blank: [] }
  const s = start(text)
  const { box, depth } = deepest(s.root, path)
  if (depth === path.length) {
    if (box.type !== 'array') throw wrongShape(path)
    const r = append(s.text, box, path, s.style, undefined, value)
    return { text: r.text, added: true, made: [], blank: r.blank }
  }
  if (box.type !== 'object') throw wrongShape(path.slice(0, depth))
  const r = append(s.text, box, path.slice(0, depth), s.style, path[depth], wrap(path.slice(depth + 1), [value]))
  return { text: r.text, added: true, made: madeOf(path, depth, path.length), blank: mergeBlank(s.whole, r.blank) }
}

/** 拿掉第 i 项，连同它和前（后）一项之间的逗号、空白 */
function dropItem(text: string, box: Node, i: number) {
  const [from, to] =
    box.items.length === 1
      ? [box.start + 1, box.end - 1]
      : i === box.items.length - 1
        ? [box.items[i - 1].end, box.items[i].end]
        : [box.items[i].start, box.items[i + 1].start]
  return text.slice(0, from) + text.slice(to)
}

/** 上级撤空了：面板新建的连键一起去掉（一层层往上），原来就空着的写回原来的样子 */
function tidy(text: string, path: Path, trace: JsonTrace): string {
  const root = scan(text)
  const box = find(root, path)
  if (!box || box.items.length || box.type === 'value') return text
  const same = (p: Path) => p.length === path.length && p.every((k, i) => k === path[i])
  if (path.length && trace.made.some(same)) {
    const up = path.slice(0, -1)
    const parent = find(root, up)!
    return tidy(dropItem(text, parent, parent.items.indexOf(childOf(parent, path.at(-1)!)!)), up, trace)
  }
  const was = trace.blank.find((b) => same(b.path))
  if (!was) return text
  return path.length ? text.slice(0, box.start + 1) + was.text + text.slice(box.end - 1) : was.text
}

/** 拿掉一个键；已经不在时只收拾空了的上级 */
export function dropJsonKey(text: string, path: Path, trace: JsonTrace): string {
  if (!Object.keys(parseJson(text)).length) return tidyBlank(text, trace)
  const up = path.slice(0, -1)
  const box = find(scan(text), up)
  const hit = box && childOf(box, path.at(-1)!)
  return tidy(hit ? dropItem(text, box, box.items.indexOf(hit)) : text, up, trace)
}

/** 拿掉数组里的一项（按值认，重复的只拿一个） */
export function dropJsonItem(text: string, path: Path, value: unknown, trace: JsonTrace): string {
  if (!Object.keys(parseJson(text)).length) return tidyBlank(text, trace)
  const box = find(scan(text), path)
  const have = jsonAt(text, path)
  const i = Array.isArray(have) ? have.map((x) => isDeepStrictEqual(x, value)).lastIndexOf(true) : -1
  return tidy(box && i >= 0 ? dropItem(text, box, i) : text, path, trace)
}

/** 整份已经是空的（用户自己删光了）：空白文件不去扫，空对象照记的原样写回去 */
const tidyBlank = (text: string, trace: JsonTrace) => (seed(text) === undefined ? tidy(text, [], trace) : text)

/** 撤完以后是不是什么都不剩（空白、空对象） */
export const jsonEmpty = (text: string) => !Object.keys(parseJson(text)).length

/** 只剩版本号这类标量和空壳，没有真东西了 */
export const jsonBare = (text: string) =>
  Object.values(parseJson(text)).every((v) => !v || typeof v !== 'object' || !Object.keys(v).length)

/**
 * 现在的值还是不是面板写的那份：对象里多出来的键不算改过（CLI 自己会往登记里补字段，例如自动更新的开关），
 * 面板写的那些键必须都在、都没变
 */
export function covers(now: unknown, written: unknown): boolean {
  if (written && typeof written === 'object' && !Array.isArray(written))
    return (
      !!now &&
      typeof now === 'object' &&
      !Array.isArray(now) &&
      Object.entries(written).every(([k, v]) => covers((now as Record<string, unknown>)[k], v))
    )
  return isDeepStrictEqual(now, written)
}
