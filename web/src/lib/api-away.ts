import type { AwayState } from '@shared/away'
import { json, request } from './api'

/**
 * 「我不在」的接口（server/away.ts）：开关和自动选过的记录。单独一个文件：api.ts 到了行数上限。
 */
export const awayApi = {
  get: (): Promise<AwayState> => request('/away'),
  set: (on: boolean): Promise<AwayState> => request('/away', json('PUT', { on })),
  /** 不给 id 时全部清掉 */
  drop: (id?: string): Promise<AwayState> =>
    request(id ? `/away/picks/${encodeURIComponent(id)}` : '/away/picks', { method: 'DELETE' }),
}
