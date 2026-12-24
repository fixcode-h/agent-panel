/** 「挂载到 Agent」页的数据和接口入参（ADR 0108、0113） */
import { z } from 'zod'
import type { MountItem } from './items.ts'
import type { MountWrite } from './ledger.ts'

/**
 * unmounted 没挂；mounted 挂着，检查过没问题；legacy 还是旧挂法（一段文字指路），能换成新的；
 * broken 挂着但没生效或被改过（看 problems）
 */
export type MountStatus = 'unmounted' | 'mounted' | 'legacy' | 'broken'

/**
 * overridden 全局说明被另一个文件顶替，约定读不到；changed 面板写的那一处被改过；missing 那一处被删了；
 * target 指过去的目录或文件不在了；unreadable 配置文件读不通（JSON / TOML 有错），面板不敢写；
 * extra 文件里有面板的标记、账上却没有（别的数据目录写的，或账本丢了）；
 * untrusted 自动保护写进去了，用户还没在那个 Agent 里点信任，钩子不会跑（不算坏，见 brokenProblems）
 */
export type MountProblemCode = 'overridden' | 'changed' | 'missing' | 'target' | 'unreadable' | 'extra' | 'untrusted'
export interface MountProblem {
  code: MountProblemCode
  /** 哪个文件（/ 分隔） */
  file: string
  /** 补充：键路径、表名、报错原文 */
  detail?: string
}

/** 算坏的那几个：没信任钩子只差用户点一下，面板写的都在，状态照样是已挂载，也不弹提醒 */
export const brokenProblems = (problems: readonly MountProblem[]) => problems.filter((p) => p.code !== 'untrusted')

/** 往 Agent 的配置里写的一处（没挂时是将要写的） */
export interface MountWriteView {
  kind: MountWrite['kind']
  file: string
  /** 写进去的内容，链接是指向的目录 */
  text: string
}

/** 以前用「安装到 Agent」装过同名技能：两份会重复。same 没改过，挂载时移进回收站；changed 改过，留着、这一个不挂 */
export interface MountConflict {
  skill: string
  path: string
  state: 'same' | 'changed'
}

/**
 * 某个条目在这个 Agent 上用不了：taken 它自己的配置里已经有同名的；installed 装着一份改过的同名技能；
 * inline-hooks 用户的钩子写成了行内的，面板的接不上去
 */
export type AgentBlocked = 'taken' | 'installed' | 'inline-hooks'

export interface MountAgentRow {
  cli: string
  name: string
  /** 能用新挂法（CLI 定义有 mount）；没有的只能写一段文字指路 */
  native: boolean
  status: MountStatus
  /** 配置目录在不在（不在多半是没装） */
  installed: boolean
  at?: string
  /** 点名一个技能怎么打，{name} 是技能名 */
  skillCall: string
  /** CLI 自带的能力（builtinCaps）：前端算联动用 */
  caps: string[]
  /** 现在勾着的条目 id（含按推荐算出来的） */
  checked: string[]
  /** 挂着的时候新冒出来、还没看过的条目 */
  fresh: string[]
  blocked: Record<string, AgentBlocked>
  problems: MountProblem[]
  writes: MountWriteView[]
  conflicts: MountConflict[]
  /** 没勾着、但以前单独装过而且没改过的技能名：挂着的时候勾上，那一份会移进回收站，界面要说一声 */
  copies?: string[]
  /** status 是 legacy 时：现在有、换成新挂法会少掉的技能名（可以当场勾回来） */
  lost?: string[]
}

export interface MountsState {
  /** 挂载目录（/ 分隔） */
  dir: string
  items: MountItem[]
  agents: MountAgentRow[]
  /** 用户把条目挪到了别的分类（items 里的 category 已经是挪过的） */
  categoryOf: Record<string, string>
}

export const MountBody = z.object({
  cli: z.string().min(1),
  /** 写进去的那一处被手改过时也照做（界面先问过用户） */
  force: z.boolean().default(false),
  /** 挂载前顺手改勾选（旧挂载换新时把少掉的勾回来） */
  picks: z.record(z.string(), z.boolean()).optional(),
})
export type MountBody = z.input<typeof MountBody>

export const MountPicksBody = z.object({
  cli: z.string().min(1),
  /** 条目 id → 勾 / 不勾；联动由服务端再算一遍 */
  set: z.record(z.string(), z.boolean()).default({}),
  /** 恢复推荐 */
  reset: z.boolean().default(false),
  /** 把现在的条目都记成看过（去掉「新」） */
  seen: z.boolean().default(false),
})
export type MountPicksBody = z.input<typeof MountPicksBody>

export const MountCategoryBody = z.object({
  id: z.string().min(1),
  /** 分类 id；null 恢复原来的 */
  category: z.string().nullable(),
})
export type MountCategoryBody = z.infer<typeof MountCategoryBody>

/**
 * 把一个一起用的工具（./companions.ts）接到一个 Agent 上，或取消；取消只删和它的 entry 一样的那一条，
 * force 是那一条多了用户自己的设置、用户看过提示照删
 */
export const CompanionBody = z.object({
  id: z.string().min(1),
  cli: z.string().min(1),
  on: z.boolean(),
  force: z.boolean().default(false),
})
export type CompanionBody = z.input<typeof CompanionBody>

/** 在项目的 AGENTS.md 里写上、撤掉那一段指路（./project-guide.ts）；force 是被改过时用户确认了照做 */
export const ProjectGuideBody = z.object({
  projectId: z.string().min(1),
  on: z.boolean(),
  force: z.boolean().default(false),
})
export type ProjectGuideBody = z.input<typeof ProjectGuideBody>
