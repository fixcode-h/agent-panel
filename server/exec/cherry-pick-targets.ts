/**
 * cherry-pick 到多个目标（用户 2026-12-02 要求项目设置里能加多个目标）：
 * - 用户点了搬到哪几个，Agent 在 targets 里写那几个；没点就按设置里的顺序搬到全部
 * - 逐个目标分别搬、分别报告；Git 停在某个目标的代码冲突上时就停下，等 Agent 解完、resume 这一个，再搬剩下的
 *   （同时开着几个冲突让 Agent 来回切目录，容易解错地方）
 */

/** cherry_pick 工具的参数 */
export interface CherryPickArgs {
  /** Git：要搬的提交（这个对话做的） */
  commits?: string[]
  /** Git：解完上次停下的代码冲突后接着搬 */
  resume?: boolean
  /** P4：要搬的 changelist（pending 或已经 submit 的） */
  changelist?: string
  /** 搬到项目设置里的哪几个目标；不写就按顺序搬到全部 */
  targets?: string[]
}

export type PickResult = {
  ok: boolean
  info: string
  /** Git：停在代码冲突上，还没搬完 */
  stopped?: boolean
  /** P4：搬过去了，但有冲突要解、或者有几个文件没搬成 */
  partial?: boolean
  /** Git：上次停在这个目标上的冲突还没解完，要先 resume，这次什么都没搬 */
  waiting?: boolean
}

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

const list = (xs: string[]) => `[${xs.map((x) => JSON.stringify(x)).join(', ')}]`

/**
 * 逐个目标搬：只有一个目标时原样返回；多个时每个目标一段，停在代码冲突上就不再往下搬，写清剩下哪些、怎么接着搬。
 * 只搬成一部分时开头写清几个好了、几个没好，结尾写怎么只重搬没好的：以前要在几段长结果里自己找哪个失败了（用户 2026-12-23）
 */
export async function pickEach(targets: string[], run: (target: string) => Promise<PickResult>): Promise<PickResult> {
  if (targets.length === 1) return run(targets[0]!)
  const parts: string[] = []
  const failed: string[] = []
  const waiting: string[] = []
  const count = { done: 0, partial: 0 }
  let stopped = ''
  let rest: string[] = []
  for (const [i, target] of targets.entries()) {
    const r = await run(target)
    parts.push(`【${target}】${r.ok ? '' : '没搬成：'}\n${r.info}`)
    if (r.stopped) {
      stopped = target
      rest = targets.slice(i + 1)
      break
    }
    if (!r.ok) (r.waiting ? waiting : failed).push(target)
    else count[r.partial ? 'partial' : 'done']++
  }
  const n = targets.length
  const head =
    count.done === n
      ? '都搬好了'
      : failed.length + waiting.length === n
        ? '都没搬成'
        : [
            count.done && `${count.done} 个搬好`,
            count.partial && `${count.partial} 个搬过去了但还有要处理的（冲突、没搬成的文件，看下面那一段）`,
            failed.length && `${failed.length} 个没搬成`,
            waiting.length && `${waiting.length} 个上次的冲突还没解完`,
            stopped && '1 个停在代码冲突上、还没搬完',
            rest.length && `${rest.length} 个还没搬`,
          ]
            .filter(Boolean)
            .join('、')
  const again =
    failed.length && failed.length < n
      ? `没搬成的：${failed.join('、')}。先按上面写的原因处理，再用同样的 commits / changelist 和 targets: ${list(failed)} 调用一次，用户已经要求过了，不用再问要不要搬；搬好的不要重复搬。处理不了就把原因告诉用户。`
      : ''
  // 停着的多半就是这批提交：resume 完已经搬好了，再用同样的 commits 搬会造出假冲突
  const unlock = waiting.length
    ? `上次的冲突还没解完的：${waiting.join('、')}。先解完冲突，用 resume: true、targets: ${list(waiting)} 接着搬完上次停下的那几个提交。那几个就是这次要搬的话，到这里就搬好了，不要再用 commits 搬一遍；是另一批提交才再调用一次。`
    : ''
  const next = rest.length
    ? `，再用同样的 commits 和 targets: ${list(rest)} 搬剩下的（后面的目标还没搬：${rest.join('、')}）`
    : ''
  const stop = stopped
    ? `停在「${stopped}」的代码冲突上：先解完冲突，用 resume: true、targets: ${list([stopped])} 接着搬完它${next}。`
    : ''
  return {
    ok: !failed.length && !waiting.length,
    ...(stopped ? { stopped: true } : {}),
    info: [`按顺序搬到 ${n} 个目标，${head}：`, ...parts, again, unlock, stop].filter(Boolean).join('\n\n'),
  }
}
