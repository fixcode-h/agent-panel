/**
 * 按目录认项目（ADR 0114）：服务端、转接程序、钩子程序、插件（经 PluginRun.pickRoot）都用这一份。
 * 外面的 Agent 只知道自己的当前目录；拿不准时宁可列出来让它传 project，也不悄悄选一个——选错了改的是别的项目。
 * 转接程序要打成单文件：这里不引 zod，也不引 node:path
 */
import { normPath } from '../text-match/index.ts'

export type NearRoot<T> =
  /** inside 当前目录在这个项目里；below 不在，但下面正好有这一个 */
  | { hit: T; how: 'inside' | 'below' }
  /** 有好几个都说得通：列出来让 Agent 传 project */
  | { many: T[] }
  | { none: true }

export interface NearOptions {
  /** 路径不分大小写（Windows） */
  win: boolean
  /** 用户目录：在它或它的上级里不往下找 */
  home?: string
}

/** 比较用的写法：/ 分隔、去掉重复和结尾的斜杠；文件系统的根得到空串，盘符根得到 `f:` */
function keyOf(p: string, win: boolean): string {
  const s = normPath(p).replace(/(?!^)\/{2,}/g, '/')
  return win ? s.toLowerCase() : s
}

const within = (child: string, dir: string) => child === dir || child.startsWith(`${dir}/`)

const isAbsolute = (p: string, win: boolean) => p.startsWith('/') || (win && /^([a-z]:[\\/]|\\\\)/i.test(p))

const pick = <T>(list: T[], how: 'inside' | 'below'): NearRoot<T> =>
  list.length > 1 ? { many: list } : { hit: list[0]!, how }

/** cwd 所在的项目，路径最长（最贴近）的优先 */
function around<T extends { root: string }>(cwd: string, list: readonly T[], win: boolean): T[] {
  const hits = list
    .filter((x) => x.root.trim())
    .map((x) => ({ x, key: keyOf(x.root, win) }))
    .filter(({ key }) => within(cwd, key))
  const longest = Math.max(...hits.map((h) => h.key.length))
  // 面板不拦同一个目录建两个项目：一样近的都留着，由调用方按「有好几个」处理
  return hits.filter((h) => h.key.length === longest).map((h) => h.x)
}

/** cwd、root 都要是绝对路径，\ 和 / 都认 */
export function nearRoot<T extends { root: string }>(cwd: string, list: readonly T[], o: NearOptions): NearRoot<T> {
  const at = keyOf(cwd, o.win)
  const inside = around(at, list, o.win)
  if (inside.length) return pick(inside, 'inside')
  // 用户目录（或更上层）、盘符根下面什么都有：在这里开会话说明不了是哪个项目
  if (!at || /^[a-z]:$/i.test(at) || (o.home && within(keyOf(o.home, o.win), at))) return { none: true }
  const below = list.filter((x) => x.root.trim() && within(keyOf(x.root, o.win), at))
  return below.length ? pick(below, 'below') : { none: true }
}

/**
 * 按 Agent 传的 project 参数找：id 全等 → 名字（不分大小写）→ 路径（项目目录，或它里面的文件、子目录）。
 * 对不上、或者有几个都对得上时返回 undefined，由调用方把能选的列出来
 */
export function byName<T extends { id: string; name: string; root: string }>(
  want: string,
  list: readonly T[],
  o: { win: boolean },
): T | undefined {
  const w = want.trim()
  if (!w) return undefined
  const only = (a: T[]) => (a.length === 1 ? a[0] : undefined)
  const byId = list.find((x) => x.id === w)
  if (byId) return byId
  const named = list.filter((x) => x.name.trim().toLowerCase() === w.toLowerCase())
  if (named.length) return only(named)
  return isAbsolute(w, o.win) ? only(around(keyOf(w, o.win), list, o.win)) : undefined
}
