/** 「挂载到 Agent」的接口契约（ADR 0108，写法见 ./define.ts）。正式后端 server/mounts/api.ts */
import { z } from 'zod'
import { MountBody, type MountRow } from '../mounts/schema.ts'
import { endpoint, shaped } from './define.ts'

const Rows = shaped<{ rows: MountRow[] }>(z.looseObject({ rows: z.array(z.unknown()) }))

export const mountsContract = {
  list: endpoint({ method: 'GET', path: '/mounts', res: Rows }),
  /** 挂载，或把已有的块换成最新的 */
  mount: endpoint({ method: 'POST', path: '/mounts/mount', body: MountBody, res: Rows }),
  unmount: endpoint({ method: 'POST', path: '/mounts/unmount', body: MountBody, res: Rows }),
  /** 全部卸下（卸载面板之前用）：手改过的不动，留在结果里 */
  unmountAll: endpoint({ method: 'POST', path: '/mounts/unmount-all', res: Rows }),
}
