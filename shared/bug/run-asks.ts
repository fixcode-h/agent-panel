import { z } from 'zod'
import type { TaskBug } from './task-bug.ts'

/**
 * 子对话请主对话跑的测试脚本（ADR 0093）：子对话不能跑 GameTest（只有主对话跑），插件经 ctx.askParent 交上去时面板记一条；
 * 主对话跑了同一份脚本（插件结果的 verified.scenario 对得上）时，面板把结论作为一条工具结果写进子对话并叫醒它，
 * 子对话照常用 quotes（kind: run）引用它写自证（selfChecks），核对、闭环判定都走一期那一套，不另开一条路
 */
export const BugRunAsk = z.object({
  id: z.string(),
  scenario: z.string().max(500),
  expect: z.enum(['red', 'green']).optional().catch(undefined),
  why: z.string().max(500).default(''),
  at: z.string(),
  /** 主对话跑完、面板交回子对话的时刻；没有就是还在等 */
  doneAt: z.string().optional(),
  passed: z.boolean().optional(),
  run: z.string().max(200).optional(),
})
export type BugRunAsk = z.infer<typeof BugRunAsk>

const KEEP = 20

/** 场景路径的比较口径：正斜杠、去掉 .json、不分大小写；一边是另一边的结尾（相对不同的根）也算同一份 */
const norm = (s: string) =>
  s
    .trim()
    .replace(/\\/g, '/')
    .replace(/\.json$/i, '')
    .replace(/^\.?\//, '')
    .toLowerCase()
export function sameScenario(a: string, b: string): boolean {
  const x = norm(a)
  const y = norm(b)
  if (!x || !y) return false
  return x === y || x.endsWith(`/${y}`) || y.endsWith(`/${x}`)
}

export function addRunAsk(
  bug: Pick<TaskBug, 'runAsks'>,
  req: { scenario: string; expect?: 'red' | 'green'; why?: string },
  id: string,
  now = new Date().toISOString(),
): BugRunAsk {
  const ask = BugRunAsk.parse({ id, scenario: req.scenario, expect: req.expect, why: req.why ?? '', at: now })
  // 同一份脚本还在等的，换成新的这条（子对话改完重请一次是常事）
  bug.runAsks = [...(bug.runAsks ?? []).filter((x) => x.doneAt || !sameScenario(x.scenario, ask.scenario)), ask].slice(
    -KEEP,
  )
  return ask
}

/** 还在等这份脚本结果的那一条 */
export const openRunAsk = (bug: Pick<TaskBug, 'runAsks'> | undefined, scenario: string) =>
  bug?.runAsks?.find((x) => !x.doneAt && sameScenario(x.scenario, scenario))

export interface RunVerdict {
  scenario: string
  passed: boolean
  run?: string
  name?: string
}

/** 记下结果；返回交给子对话的那条工具结果（和 ue_gametest 的报告同形，quotes 能逐字引用、scenarioOf 能读出 succeeded） */
export function settleRunAsk(ask: BugRunAsk, v: RunVerdict, now = new Date().toISOString()): string {
  ask.doneAt = now
  ask.passed = v.passed
  if (v.run) ask.run = v.run.slice(0, 200)
  return JSON.stringify({
    succeeded: v.passed,
    outcome: v.passed ? 'passed' : 'failed',
    ...(v.name ? { name: v.name } : {}),
    scenario: v.scenario,
    ...(v.run ? { runId: v.run } : {}),
    by: 'parent',
  })
}

/** 叫醒子对话的那一句：期望对不上时直接说 */
export function runAskPrompt(ask: BugRunAsk, v: RunVerdict): string {
  const got = v.passed ? '通过' : '失败'
  const want = ask.expect === 'red' ? '失败' : ask.expect === 'green' ? '通过' : ''
  const off = want && want !== got ? `，和你期望的「${want}」不一样：先查为什么，别直接记成验证结果` : ''
  return `【面板】主对话替你跑了测试脚本 ${v.scenario}${v.run ? `（运行 ${v.run}）` : ''}：${got}${off}。结论作为一条工具结果记在你的对话里（"succeeded":${v.passed}），写自证时 quotes 用 kind: run 引用它，selfChecks 写 method: script、verdict 照结果填。`
}
