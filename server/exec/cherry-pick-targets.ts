/**
 * cherry-pick 到多个目标（用户 2026-12-02 要求项目设置里能加多个目标）：
 * - 用户点了搬到哪几个，Agent 在 targets 里写那几个；没点就按设置里的顺序搬到全部
 * - 逐个目标分别搬、分别报告；Git 停在某个目标的代码冲突上时就停下，等 Agent 解完、resume 这一个，再搬剩下的
 *   （同时开着几个冲突让 Agent 来回切目录，容易解错地方）
 */

export type PickResult = { ok: boolean; info: string; stopped?: boolean }

/** 比较用：去掉结尾的斜杠、统一斜杠方向、不分大小写（Windows 目录和用户手写的分支名大小写常常对不上） */
const norm = (s: string) => s.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
const lastPart = (s: string) => norm(s).split('/').at(-1) ?? ''

/**
 * 按 Agent 写的 targets 从项目设置里挑出要搬的目标。写全名、写目录最后一段都认（只认唯一对得上的），
 * 设置里没有的整次拒绝并列出能写的，免得搬到设置外的地方
 */
export function chooseTargets(all: string[], asked: string[] | undefined): { targets: string[] } | { info: string } {
  const wanted = (asked ?? []).map((x) => x.trim()).filter(Boolean)
  if (!wanted.length) return { targets: all }
  const out: string[] = []
  const bad: string[] = []
  for (const w of wanted) {
    const exact = all.find((t) => norm(t) === norm(w))
    const byName = all.filter((t) => lastPart(t) === lastPart(w))
    const hit = exact ?? (byName.length === 1 ? byName[0] : undefined)
    if (!hit) bad.push(w)
    else if (!out.includes(hit)) out.push(hit)
  }
  if (bad.length)
    return {
      info: `targets 里这些不是项目设置的 cherry-pick 目标：${bad.join('、')}。能写的有：${all.map((t) => `「${t}」`).join('、')}；要加新目标请用户到项目设置里加。`,
    }
  return { targets: out }
}

/** 逐个目标搬：只有一个目标时原样返回；多个时每个目标一段，停在代码冲突上就不再往下搬，写清剩下哪些、怎么接着搬 */
export async function pickEach(targets: string[], run: (target: string) => Promise<PickResult>): Promise<PickResult> {
  if (targets.length === 1) return run(targets[0]!)
  const parts: string[] = []
  let ok = true
  for (const [i, target] of targets.entries()) {
    const r = await run(target)
    ok &&= r.ok
    parts.push(`【${target}】${r.ok ? '' : '没搬成：'}\n${r.info}`)
    const rest = targets.slice(i + 1)
    if (r.stopped && rest.length) {
      const list = (xs: string[]) => `[${xs.map((x) => JSON.stringify(x)).join(', ')}]`
      parts.push(
        `停在「${target}」的代码冲突上，后面的目标还没搬：${rest.join('、')}。先解完冲突，用 resume: true、targets: ${list([target])} 接着搬完它，再用同样的 commits 和 targets: ${list(rest)} 搬剩下的。`,
      )
      return { ok, stopped: true, info: parts.join('\n\n') }
    }
  }
  return { ok, info: `按顺序搬到 ${targets.length} 个目标：\n\n${parts.join('\n\n')}` }
}
