import type { AwayState } from '@shared/away'
import { awayContract as AW } from '@shared/api-contract/away'
import { call } from './api/call'

/**
 * 「我不在」的接口（server/away.ts）：开关和自动选过的记录。单独一个文件：api.ts 到了行数上限。
 */
export const awayApi = {
  get: (): Promise<AwayState> => call(AW.get),
  set: (on: boolean): Promise<AwayState> => call(AW.set, { body: { on } }),
  /** 不给 id 时全部清掉 */
  drop: (id?: string): Promise<AwayState> => (id ? call(AW.dropPick, { params: { id } }) : call(AW.dropPicks)),
}
