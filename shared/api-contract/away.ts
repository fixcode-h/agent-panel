/**
 * 「我不在」的接口契约（写法见 ./define.ts；服务端 server/away.ts 的 /away/*）：开关和自动选过的记录。
 */
import { z } from 'zod'
import { AwayState } from '../away.ts'
import { endpoint } from './define.ts'

export const awayContract = {
  get: endpoint({ method: 'GET', path: '/away', res: AwayState }),
  set: endpoint({ method: 'PUT', path: '/away', body: z.object({ on: z.boolean() }), res: AwayState }),
  /** 清掉一条自动选过的记录 */
  dropPick: endpoint({ method: 'DELETE', path: '/away/picks/:id', res: AwayState }),
  /** 全部清掉 */
  dropPicks: endpoint({ method: 'DELETE', path: '/away/picks', res: AwayState }),
}
