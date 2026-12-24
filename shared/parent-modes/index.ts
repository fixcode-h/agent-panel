/**
 * 父对话模式注册表（设计稿 designs/全能主对话角色-设计稿.md，用户 2026-11-29 定）：
 * 项目里能分派子对话的顶层对话（父对话）该怎么做，以前全挂在「是不是协调器」一个布尔量上（钩子身份、提示词、工具注册各写一处），
 * 再加一种就会到处写 if。现在一种做法一行，主流程只按字段取值、不按模式名写分支；新加一种就在这里加一行。
 *
 * - coordinate：协调器原来的做法——只统筹不动手（就地微改动除外），模型自己决定开子对话、派子任务、启动工作流，子对话收尾前必须评审。
 * - solo：「全能」——像在终端里直接用 Claude Code：父对话什么都自己做，不开工作流，子对话只在用户明确分配时开，
 *   子对话收尾不过评审门禁，引导模型的钩子关掉、只留安全类守卫，一轮做完就停（不推「接着做」）。
 */

export const PARENT_MODE_KEYS = ['coordinate', 'solo'] as const
export type ParentModeKey = (typeof PARENT_MODE_KEYS)[number]

export interface ParentMode {
  key: ParentModeKey
  /** 父对话能改哪些文件：tiny 只认就地微改动登记过的（其余被只读身份守卫拦下），all 随便改 */
  editFiles: 'tiny' | 'all'
  /** 能不能启动工作流（还要角色开了 canPlan） */
  workflows: boolean
  /** 子对话什么时候能开：auto 模型自己判断；explicit 只认用户的分配（分配命令或用户在放行卡上同意） */
  delegate: 'auto' | 'explicit'
  /** 能不能用面板的 spawn_agents 派子任务（全能对话用 CLI 自带的子代理做只读调研） */
  subtasks: boolean
  /** CLI 自带的子代理（Claude Code 的 Task / Agent）开不开：协调器的活都走面板的子任务，全能对话保留原生的 */
  nativeAgents: boolean
  /** 面板推不推「接着做」：push 计划没做完、没交代结束就推；native 和直接用 CLI 一样，一轮做完就停 */
  nudge: 'push' | 'native'
  /** 子对话默认用哪个内置角色（key）；全能对话的子对话不写 role 时用它 */
  childRole: string
  /** 子对话收尾（submit_merge）要不要过评审门禁：required 必须先评审；onRequest 只在用户要评审时才评审 */
  childReview: 'required' | 'onRequest'
  /** 这种模式下关掉的内置钩子（引导模型怎么做事的那些；安全类守卫不在这里关） */
  hooksOff: readonly string[]
  /**
   * 这种模式下不直接列出、收进 more_tools 的面板工具：工具说明每次调用都整份带着，
   * 全能对话只在用户分配时才开子对话，管子对话的几个平时用不到（2026-11-29 实跑分析 4.1）。
   * create_conversation、finish_child 留着：用户 /impl 时要直接能开，子对话做完推回的信点名要 finish_child
   */
  deferTools: readonly string[]
  /** 最好配哪一档的模型：high 是没有分工和评审兜底、全靠模型自己，弱一点的给一句提示（./model-hint.ts）；any 都行 */
  wants: 'high' | 'any'
}

/** 全能对话关掉的内置钩子：都是「教模型怎么干活」的引导，Claude Code 自己做得到；推送、危险命令、凭据、临时文件这些安全守卫照常 */
const SOLO_HOOKS_OFF = [
  'keep-going',
  'restore-plan',
  'read-only-guard',
  'search-spec-guard',
  'skill-reread-guard',
  'big-read-guard',
  'read-before-edit',
  'check-config-guard',
  'loop-hint',
  'plan-pace',
  'verify-before-end',
] as const

export const PARENT_MODES: Record<ParentModeKey, ParentMode> = {
  coordinate: {
    key: 'coordinate',
    editFiles: 'tiny',
    workflows: true,
    delegate: 'auto',
    subtasks: true,
    nativeAgents: false,
    nudge: 'push',
    childRole: 'worker',
    childReview: 'required',
    hooksOff: [],
    deferTools: [],
    wants: 'any',
  },
  solo: {
    key: 'solo',
    editFiles: 'all',
    workflows: false,
    delegate: 'explicit',
    subtasks: false,
    nativeAgents: true,
    nudge: 'native',
    childRole: 'implementer',
    childReview: 'onRequest',
    hooksOff: SOLO_HOOKS_OFF,
    deferTools: ['list_conversations', 'send_to_conversation'],
    wants: 'high',
  },
}

/** 角色的父对话模式：旧数据、没写的按协调器的做法 */
export const parentModeOf = (a: { parentMode?: string } | undefined): ParentMode =>
  PARENT_MODES[(a?.parentMode as ParentModeKey) ?? 'coordinate'] ?? PARENT_MODES.coordinate

/** 子对话的门禁按父对话的模式：父对话的角色是全能这类时，子对话收尾不要求评审 */
export const childReviewRequired = (parentAgent: { parentMode?: string } | undefined) =>
  parentModeOf(parentAgent).childReview === 'required'

/** 子对话分配的放行门禁：全能对话里模型想开子对话、用户又没用分配命令时拦下，用户在放行卡上同意才开 */
export const CHILD_ASSIGN_GATE = 'child-assign'

/** 用户分配子对话的命令（shared/commands.ts 里展开成「用户分配」一节）：全能对话里只有这几条能直接开子对话 */
export const ASSIGN_COMMANDS = ['impl', 'review', 'sub', 'design'] as const

/** 这一轮用户的原话是不是一条分配命令（看用户自己打的字，不看模型的回复） */
export function userAssigned(prompt: string) {
  const name = /^\/([^\s/]+)/.exec(prompt.trim())?.[1] ?? ''
  return (ASSIGN_COMMANDS as readonly string[]).includes(name)
}

/** 全能对话里模型自己要开子对话时的拦截原因（放行提示由 gateDeny 接在后面） */
export const CHILD_ASSIGN_DENY =
  '【面板】这个对话是「全能」主对话：子对话只在用户分配时开（用户发 /impl、/review、/sub、/design）。用户没要求就自己做，不要开子对话。'
