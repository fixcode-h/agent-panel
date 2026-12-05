/**
 * 结构提醒：挂在改代码风格检查的表里（./style-checks.ts 的 STYLE_CHECKS），改文件前看这次要新增的行，
 * 往已有文件一次加了好几个新函数、或者新加的布尔状态成员让文件里的标记变多时，提醒 Agent 先判断结构
 * （designs/Agent编码质量-问题分析与方案.md 的 S2）。
 *
 * 和风格检查不一样的地方：这里是「建议」不是「不符合」，由 Agent 自己判断要不要动结构（用户 2026-12-05 定），
 * 文案写成要它先想一下的问题，标 advice，提醒头另写。也不按文件行数提醒：文件长不是问题，职责混在一起才是。
 * 认函数和布尔成员用 ./structure.ts（评审的结构事实用同一份），一种语言只在那边加一行
 */
import type { StyleCheck, StyleCheckInput, StyleFinding } from './style-checks.ts'
import { fnDefsIn, flagsIn, freshNames } from './structure.ts'

/** 这次往已有文件新加几个函数起提醒：一个多半是同一职责里的辅助函数 */
const GROW_MIN_FNS = 2
/** 文件里已经有这么多函数时，新加一个也提醒：大系统里最容易一轮轮往下堆 */
const BUSY_FILE_FNS = 15
/** 加上这次新加的，文件里布尔状态成员到这么多才提醒：一两个布尔很正常 */
const FLAGS_MIN = 3

const names = (xs: string[], n = 4) =>
  xs
    .slice(0, n)
    .map((x) => `\`${x}\``)
    .join('、') + (xs.length > n ? ' 等' : '')

const lines = (text: string) => (text ? text.replace(/\r\n/g, '\n').split('\n') : [])

/** 往已有文件新加函数：先问是不是这个文件原有职责的一部分 */
function grow(file: string, { added, before }: StyleCheckInput): StyleFinding[] {
  if (!before) return []
  const fresh = freshNames(fnDefsIn(file, added), before)
  if (!fresh.length) return []
  const existing = fnDefsIn(file, lines(before)).length
  if (fresh.length < GROW_MIN_FNS && existing < BUSY_FILE_FNS) return []
  return [
    {
      key: 'grow',
      text: `往已有的文件里新加 ${names(fresh)}（文件里原有 ${existing} 个函数）：先判断它们是不是这个文件原有职责的一部分。是新职责（新流程、新表现、接新的外部系统、别处也会用的通用能力）就放进按职责命名的新文件，这里只留调用或注册；属于原有职责的放在同类函数旁边，照常写。文件长不是问题，职责混在一起才是。`,
    },
  ]
}

/** 新加布尔状态成员：先问是不是同一条流程的不同阶段 */
function flags(file: string, { added, before }: StyleCheckInput): StyleFinding[] {
  const fresh = freshNames(flagsIn(file, added), before)
  if (!fresh.length) return []
  const old = flagsIn(file, lines(before))
  if (old.length + fresh.length < FLAGS_MIN) return []
  return [
    {
      key: 'flags',
      text: `新加状态标记 ${names(fresh)}${old.length ? `（文件里已有 ${names(old)}）` : ''}：先看它们是不是同一条流程的不同阶段（请求中、已发出、已完成、挂起、已退出）。是的话收成一个状态字段 + 转移表，回调进来先查表；一次会话的数据收进一个对象，一处新建、一处丢弃。修时序 Bug 时再加一个标记绕开，往往只是把问题挪了地方。`,
    },
  ]
}

/** 结构技能按语言点名：没有专门技能的语言点名通用的 coding-standards */
const SKILL_BY_LANG: { file: RegExp; skill: string }[] = [
  { file: /\.lua$/i, skill: 'lua-architecture' },
  { file: /\.(?:[cm]?[jt]sx?)$/i, skill: 'ts-architecture' },
]
/** ./structure.ts 认得、上面又没有专门技能的语言 */
const OTHER = /\.(?:cpp|cc|cxx|h|hh|hpp|hxx|cs|py|kts?|go)$/i

const rows = (file: RegExp, skill: string): StyleCheck[] => [
  { id: 'struct-grow', skill, file, advice: true, run: (i) => grow(i.file, i) },
  { id: 'struct-flags', skill, file, advice: true, run: (i) => flags(i.file, i) },
]

export const STRUCTURE_CHECKS: StyleCheck[] = [
  ...SKILL_BY_LANG.flatMap((s) => rows(s.file, s.skill)),
  ...rows(OTHER, 'coding-standards'),
]
