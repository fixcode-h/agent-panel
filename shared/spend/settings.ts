/**
 * 全局花费设置（Settings.spend）：全局上限、统计用哪种币、美元和人民币怎么折算。
 * 只引 zod 和 ./line.ts：settings-schema.ts 要用它
 */
import { z } from 'zod'
import { Currency } from './line.ts'

/** 折算用的默认汇率。固定值，用户能改；不联网取：离线能用，而且同一笔钱不会每天看都不一样 */
export const USD_CNY_DEFAULT = 7

export const SPEND_PERIODS = ['day', 'month'] as const
export type SpendPeriod = (typeof SPEND_PERIODS)[number]

export const SpendSettings = z
  .object({
    /** 上限金额（按下面的 currency）；0 是不限。只管走供应商（按量付费）的，用账号登录的不算也不拦 */
    cap: z.number().min(0).max(10_000_000).catch(0).default(0),
    /** 按自然日还是自然月（本机时间）清零 */
    period: z.enum(SPEND_PERIODS).catch('month').default('month'),
    /** 上限和用量页的合计用哪种币 */
    currency: Currency.catch('CNY').default('CNY'),
    /** 1 美元等于多少人民币：两种币要加在一起时用 */
    usdCny: z.number().min(1).max(50).catch(USD_CNY_DEFAULT).default(USD_CNY_DEFAULT),
  })
  .prefault({})
export type SpendSettings = z.infer<typeof SpendSettings>
