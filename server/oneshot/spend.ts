/** 一次性小活的用量记进全局账本：没有对话可挂，不记就等于这笔钱没花过，全局上限也拦不住 */
import type { ApiConfig } from '../../shared/accounts.ts'
import type { CliDefinition } from '../../shared/clis.ts'
import { apiMappedModel, apiModelInfo } from '../../shared/models/catalog.ts'
import type { OneshotJob } from '../../shared/oneshot/jobs.ts'
import { LedgerRow, type LOOKUP_JOB } from '../../shared/spend/ledger.ts'
import { addMoney, type Money } from '../../shared/spend/money.ts'
import { priceUsage } from '../../shared/spend/price.ts'
import type { TokenTotals } from '../../shared/usage.ts'
import { mergedModelCatalog } from '../cli/model-catalog-store.ts'
import { noteSpend } from '../usage/ledger.ts'

export interface OneshotSpend {
  job: OneshotJob | typeof LOOKUP_JOB
  project?: string
  /** 走哪家；用 CLI 账号的没有 */
  api?: ApiConfig
  /** 用哪个 CLI 跑的；直连的没有 */
  def?: Pick<CliDefinition, 'id' | 'cost'>
  /** 实际用的模型，不带 CLI 的 provider 前缀 */
  model: string
  tokens: TokenTotals
  /** CLI 自己报的这次花费（美元） */
  reportedUsd?: number
}

/** 记一次；一个 token 都没用、也没花钱的（没连上、密钥不对）不记。返回这次花了多少，没有单价算不出来的是空 */
export async function noteOneshot(o: OneshotSpend): Promise<Money | undefined> {
  if (!Object.values(o.tokens).some((n) => n > 0) && !o.reportedUsd) return undefined
  const entries = await mergedModelCatalog().catch(() => [])
  const { entry } = apiModelInfo(o.model, o.api, entries)
  const price = priceUsage(o.tokens, {
    entry,
    viaApi: !!o.api,
    reports: !!o.def?.cost,
    reportedUsd: o.reportedUsd,
    at: new Date(),
  })
  await noteSpend(
    LedgerRow.parse({
      ...o.tokens,
      ...price,
      api: o.api?.id,
      apiName: o.api?.name,
      cli: o.def?.id,
      model: apiMappedModel(o.model, o.api) || o.model,
      job: o.job,
      project: o.project,
      runs: 1,
    }),
  )
  return price.price ? addMoney(undefined, price.cost, price.currency) : undefined
}
