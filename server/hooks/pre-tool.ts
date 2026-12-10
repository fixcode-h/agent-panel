import type { HookAnswer, HookFacts } from '../../shared/hooks/index.ts'

/**
 * 工具调用前的统一管线（梳理稿 M2，2026-12-10）：以前 dispatch.ts 的 onHook 里手写一串「守卫 → 用户钩子 → 教训拦截 →
 * 推送 → 签出 → 留底」，谁先谁后、谁说了算要读整段代码才知道。现在每一步登记成一个阶段，按登记顺序跑：
 * - 一个阶段返回 deny：后面的都不跑，这次调用被拒绝（被拒绝的调用不会执行，推送、签出、留底都白做）；
 * - 返回 context：攒起来，全部放行后按 rank 从小到大拼成补给模型的说明（rank 只管说明的先后，不管执行顺序）；
 * - 什么都不返回：只做了副作用（拍快照、留底）。
 * 外面一层是工具网关（server/tool-gateway/gateway.ts 的 wrap）：它先认调用、再调这条管线，管线放行后才按需改道、校验、记调用记录。
 * 管线阶段的完整顺序见 docs/modules/server/pre-tool-pipeline.md。
 */
export interface PreToolStage {
  /** 阶段名：日志和文档里用，和设置里的内置钩子 id 对得上的就用那个 id */
  id: string
  run: (facts: HookFacts) => PreToolOutcome | void | Promise<PreToolOutcome | void>
}

export interface PreToolOutcome {
  deny?: string
  context?: string
  /** context 在拼好的说明里排第几（小的在前）；不写按 100 */
  rank?: number
}

/** 按顺序跑阶段：第一个拒绝的说了算；都放行时按 rank 拼说明 */
export async function runPreTool(stages: PreToolStage[], facts: HookFacts): Promise<HookAnswer & { by?: string }> {
  const notes: { text: string; rank: number; at: number }[] = []
  for (const s of stages) {
    const r = await s.run(facts)
    if (!r) continue
    if (r.deny) return { deny: true, reason: r.deny, by: s.id }
    if (r.context) notes.push({ text: r.context, rank: r.rank ?? 100, at: notes.length })
  }
  const ctx = notes.sort((a, b) => a.rank - b.rank || a.at - b.at).map((n) => n.text)
  return ctx.length ? { context: ctx.join('\n\n') } : {}
}
