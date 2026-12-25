import type { GrantRule, Task, TaskMessage } from '../schema.ts'

/**
 * 对话里的放行记录（按之前的拒绝处理的也一样）怎么显示：
 * - 自动允许的：不在对话里占地方（用户 2026-12-25「自动允许的不需要显示这个」），看输入框上方的「放行规则」，或者点开那张工具卡片；
 * - 已经挂到工具卡片上的（某个 ToolUse.grant.note 指向它）：不再单独显示，看卡片上的小标；
 * - 按之前的拒绝处理、又没挂上的（CLI 没报出工具行）：同一条拒绝、中间只隔着 Agent 回复的连续几条合成一行，放在第一条的位置。
 * 用户自己点的允许 / 拒绝（via user）不合并、不藏，画成「你允许了」那一行。只看结构化字段 grant，不解析文案
 */
export interface GrantNotes {
  /** 不单独显示的放行记录：自动允许的、挂到卡片上的，和被合并进前面那一行的 */
  hidden: Set<string>
  /** 其中自动允许的和挂到卡片上的：对话分段时直接跳过（合并掉的还要留在同一段里，合并行才数得全） */
  skipped: Set<string>
  /** 合并行：第一条的 id → 这一串（含第一条），只有一条的也在里面 */
  runs: Map<string, TaskMessage[]>
}

const memo = new WeakMap<readonly TaskMessage[], GrantNotes>() // 模块状态：按消息数组缓存，数组换了自动失效

const auto = (m: TaskMessage) => m.role === 'system' && !!m.grant && m.grant.via !== 'user'
const sameKind = (a: TaskMessage, b: TaskMessage) =>
  (a.grant!.rule ?? a.grant!.label) === (b.grant!.rule ?? b.grant!.label) && a.step === b.step

export function grantNotes(msgs: readonly TaskMessage[]): GrantNotes {
  const hit = memo.get(msgs)
  if (hit) return hit
  const skipped = new Set<string>()
  for (const m of msgs) {
    if (auto(m) && !m.grant!.denied) skipped.add(m.id)
    for (const tool of m.tools) if (tool.grant?.note) skipped.add(tool.grant.note)
  }
  const hidden = new Set(skipped)
  const runs = new Map<string, TaskMessage[]>()
  let run: TaskMessage[] | undefined
  for (const m of msgs) {
    if (auto(m) && !skipped.has(m.id)) {
      if (run && sameKind(run[0], m)) {
        run.push(m)
        hidden.add(m.id)
      } else {
        run = [m]
        runs.set(m.id, run)
      }
      continue
    }
    // 中间只隔着 Agent 的回复、不单独显示的放行记录时还算连续；用户发话、别的系统消息就断开
    if (m.role === 'agent' || skipped.has(m.id)) continue
    run = undefined
  }
  const out = { hidden, skipped, runs }
  memo.set(msgs, out)
  return out
}

export interface GrantSummary {
  /** 记下的规则里允许的、拒绝的各几条 */
  allowed: number
  denied: number
  /** 面板替你允许过的那几次（按之前的拒绝处理的不算） */
  autoAllowed: TaskMessage[]
  /** 有东西可看才显示入口：拒绝过、后来又撤销了的，留在对话里的记录不算，不然点开是空的 */
  any: boolean
}

/** 输入框上方「放行规则」入口写什么、显不显示（web GrantRulesButton） */
export function grantSummary(task: { messages: readonly TaskMessage[]; grants?: Task['grants'] }): GrantSummary {
  const rules: readonly GrantRule[] = task.grants?.rules ?? []
  const denied = rules.filter((g) => g.denied).length
  const autoAllowed = task.messages.filter((m) => auto(m) && !m.grant!.denied)
  return { allowed: rules.length - denied, denied, autoAllowed, any: rules.length > 0 || autoAllowed.length > 0 }
}
