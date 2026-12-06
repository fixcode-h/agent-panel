import { z } from 'zod'

/**
 * 对话之间的等待（ADR 0099，设计稿 designs/子对话等待其他对话-设计稿.md）：
 * 一个对话（多半是子对话）要等别的对话到达某个状态才能接着做，登记一条等待；面板按对话状态判断，到了叫醒它。
 * 数据只记在等的一方（Task.watch），被等的一方什么都不写。只放结构，判定在 ./conditions.ts，读写在 ./index.ts
 */

/** 等的对象：id 是对话 id，title 是登记时的标题（被删了也说得出是谁） */
export const WaitTarget = z.object({ id: z.string(), title: z.string().default('') })
export type WaitTarget = z.infer<typeof WaitTarget>

/** 某个对象的某个条件现在成没成立：等待条逐条打勾 */
export const WaitMark = z.object({
  target: z.string(),
  cond: z.string(),
  ok: z.boolean(),
  /** 现在实际是什么样（「执行中，计划 3/5」） */
  actual: z.string().max(300).default(''),
})
export type WaitMark = z.infer<typeof WaitMark>

/**
 * 一条等待的结局：met 到了；unreachable 等不到了（对方删了、失败停下了）；timeout 超时；
 * skipped 用户点「不等了，继续」；forced 用户点「已经好了，继续」；canceled 撤掉不叫醒（用户取消、Agent 自己取消、对话被停止）
 */
export const WaitState = z.enum(['waiting', 'met', 'unreachable', 'timeout', 'skipped', 'forced', 'canceled'])
export type WaitState = z.infer<typeof WaitState>

export const ConvWait = z.object({
  id: z.string(),
  targets: z.array(WaitTarget).min(1).max(6),
  /** 条件 id（见 ./conditions.ts 的注册表），可以几个 */
  until: z.array(z.string()).min(1).max(8),
  /** until 里有 step 时：对方计划里哪一步（标题或 id） */
  step: z.string().max(200).default(''),
  /** 多个对象（或多个条件）时：all 全部成立才算到，any 一个成立就算 */
  mode: z.enum(['all', 'any']).default('all'),
  /** 被卡住的自己计划里的那一步（PlanWait kind conv，ref 是这条等待的 id） */
  planStep: z.string().default(''),
  /** 登记的时间：事件类条件（turn_end、report）只认这之后发生的 */
  since: z.string(),
  /** 超时的时间点，没有就一直等 */
  timeoutAt: z.string().optional(),
  /** 为什么等（message_parent 的 text）：给人看，不叫醒父对话 */
  reason: z.string().max(2000).default(''),
  /** 到了之后：wake 叫醒等的一方；start 启动它（create_conversation 的 after：排在别的子对话之后，前置合回再开始） */
  then: z.enum(['wake', 'start']).default('wake'),
  /** 谁登记的：agent 是对话自己（message_parent 的 wait），parent 是父对话派单时（after） */
  by: z.enum(['agent', 'parent']).default('agent'),
  state: WaitState.default('waiting'),
  marks: z.array(WaitMark).max(48).default([]),
  /** 结束的时间和一句说明（到了 / 等不到的原因） */
  endedAt: z.string().optional(),
  note: z.string().max(1000).default(''),
})
export type ConvWait = z.infer<typeof ConvWait>

/** 任务上这个功能的子对象（功能专属的字段收进子对象，AGENTS.md 结构规则） */
export const TaskWatch = z.object({
  /** 在等的在前、结束的只留最近 WAIT_HISTORY 条 */
  waits: z.array(ConvWait).default([]),
})
export type TaskWatch = z.infer<typeof TaskWatch>

/** 结束了的等待留几条：父子往来记录、计划备注够用 */
export const WAIT_HISTORY = 10
/** 一次最多等几个对象、几个条件 */
export const WAIT_TARGETS_MAX = 6
export const WAIT_CONDS_MAX = 8
