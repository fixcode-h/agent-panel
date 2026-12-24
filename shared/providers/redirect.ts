/** 带着对话里的临时改道（shared/quota-resume.ts 的 swaps）算这一次用谁跑：工作流的节点、子任务也经过这里 */
import type { ProviderSwap } from '../quota-resume.ts'
import { swapHits } from '../quota-resume.ts'
import type { Settings } from '../settings-schema.ts'
import { agentRun, runKeyOf, type AgentRun } from '../settings.ts'
import { withTaskModel } from '../tasks/run.ts'
import type { RunSource } from './route.ts'

/**
 * 和 agentRun 一样，但会顺着这个对话记下的改道换：原来那家断了、换到的备用后来也断了，就再往下换。
 * 改道按记下的先后走一遍、每条最多用一次，等于把当时怎么换的重演一遍：不会绕圈，
 * 「A 断了换 B，后来 B 断了又换回 A」的最后停在 A，和对话里写的那一行一致。
 * swapped 是改道前那次运行的键，界面写「原来是 X，临时换到 Y」用；没改道、又换回了原来那个的都没有
 */
export function agentRunWith(
  a: RunSource & { effort?: string },
  settings: Settings,
  swaps: readonly ProviderSwap[] | undefined,
): AgentRun & { swapped?: string } {
  const own = agentRun(a, settings)
  if (!swaps?.length || own.problem) return own
  const origin = runKeyOf(own, settings)
  let run = own
  let key = origin
  for (const s of swaps) {
    if (!swapHits(s, key)) continue
    // 换了一家，原来指定的思考强度不一定认：用新那边的默认
    run = agentRun({ cli: s.to.cli, model: s.to.model }, settings)
    key = runKeyOf(run, settings)
  }
  return key === origin ? own : { ...run, swapped: origin }
}

/**
 * 这个对话里现在生效的改道，写成「谁出了问题 → 现在用谁」，界面上那一行用。
 * 从用户选的那个写到现在在用的，中间也断过的备用不单列；转了一圈又回到原来那个的不算。
 * from 是运行的键，整家都换掉的是「供应商::*」
 */
export function swapsNow(swaps: readonly ProviderSwap[] | undefined, settings: Settings) {
  const keyOf = (s: ProviderSwap) => runKeyOf(agentRun({ cli: s.to.cli, model: s.to.model }, settings), settings)
  const out: { from: string; to: string }[] = []
  for (const [i, s] of (swaps ?? []).entries()) {
    if (swaps!.slice(0, i).some((e) => swapHits(s, keyOf(e)))) continue
    let to = keyOf(s)
    for (const later of swaps!.slice(i + 1)) if (swapHits(later, to)) to = keyOf(later)
    if (!swapHits(s, to)) out.push({ from: s.from, to })
  }
  return out
}

/**
 * 对话这一轮用谁跑：角色 + 对话自己选的（withTaskModel）+ 这个对话里的临时改道。
 * 服务端启动、预热、比「换没换」，界面显示现在的模型，都用这一个：少算了改道，页面上写的就不是实际在跑的那家。
 * 改道不改 task.cli / task.model，清掉 swaps 就原样换回去；不用角色的对话传 id 为空的默认角色
 */
export function convRun<A extends { id: string; cli: string; model: string; effort: string }>(
  agent: A,
  task: Parameters<typeof withTaskModel>[1] & { quotaResume?: { swaps?: ProviderSwap[] } },
  settings: Settings,
) {
  return agentRunWith(withTaskModel(agent, task), settings, task.quotaResume?.swaps)
}
