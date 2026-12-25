import { noThinkBody } from '../../../shared/cli/api-vendors.ts'
import { cheapRun } from '../../../shared/providers/cheap.ts'
import { apiModelInfo } from '../../../shared/models/catalog.ts'
import { scanTokens } from '../../../shared/knowledge/history/pick.ts'
import type { HistoryState } from '../../../shared/knowledge/history/types.ts'
import type { Agent, Project, Settings } from '../../../shared/schema.ts'
import { agentRun, runCliSettings, runModelName, type AgentRun } from '../../../shared/settings.ts'
import { priceUsage } from '../../../shared/spend/price.ts'
import { mergedModelCatalog } from '../../cli/model-catalog-store.ts'
import { experienceRun } from '../../experience/ai.ts'
import { goesDirect, oneshotBlocked, oneshotBy } from '../../oneshot/index.ts'
import { spendBlocked } from '../../usage/cap.ts'

/**
 * 找这一次用谁：设置 →「经验」里指定了提炼用的模型就用它（同一类活），没指定的用项目默认角色那家供应商里便宜的那个。
 * 这是归类、不是写代码，便宜模型够用
 */
export async function historyRun(project: Project, agents: Agent[], settings: Settings): Promise<AgentRun> {
  const exp = settings.experience
  if (exp.cli || exp.model) return experienceRun(exp, settings)
  const agent = agents.find((a) => a.id === project.defaultAgentId)
  const entries = await mergedModelCatalog().catch(() => undefined)
  return cheapRun(settings, agentRun(agent ?? { cli: '', model: '' }, settings), entries)
}

/** 页面上写的「用谁、能不能跑、大约多少钱」 */
export async function historyPlan(run: AgentRun, settings: Settings) {
  const by = oneshotBy({ run, settings })
  const blocked = oneshotBlocked({ run, settings }) || (await spendBlocked(run.api))
  const account = !run.api
  /** 这样找一次大约多少钱；没有单价、不按量收钱的算不出来 */
  let costOf = (_o: Omit<Parameters<typeof scanTokens>[0], 'thinks'>): HistoryState['cost'] | undefined => undefined
  if (!account && goesDirect({ run, settings })) {
    const api = runCliSettings(settings, run).api!
    const entries = await mergedModelCatalog().catch(() => [])
    const { entry } = apiModelInfo(runModelName(run, settings), api, entries)
    // 会思考、又没登记过怎么关的：想的那部分也按输出收钱
    const thinks = !Object.keys(noThinkBody(api)).length && !!entry?.efforts.length
    costOf = (o) => {
      const use = scanTokens({ ...o, thinks })
      const p = priceUsage(
        { inputTokens: use.input, outputTokens: use.output, cacheReadTokens: 0, cacheWriteTokens: 0 },
        { entry, viaApi: true, reports: false, at: new Date() },
      )
      // 没有单价的不写钱数：写 0 会让人以为不花钱
      return p.price && use.input ? { [p.currency]: p.cost } : undefined
    }
  }
  return { by, blocked, account, costOf }
}
