/** 「挂载到 Agent」的接口契约（ADR 0108、0113，写法见 ./define.ts）。正式后端 server/mounts/api.ts */
import { z } from 'zod'
import { MountBody, MountCategoryBody, MountPicksBody, type MountsState } from '../mounts/schema.ts'
import { endpoint, shaped } from './define.ts'

const State = shaped<MountsState>(
  z.looseObject({ dir: z.string(), items: z.array(z.unknown()), agents: z.array(z.unknown()) }),
)

export const mountsContract = {
  state: endpoint({ method: 'GET', path: '/mounts', res: State }),
  /** 改勾选；挂着的 Agent 马上换挂载目录里的内容，新开的会话生效 */
  picks: endpoint({ method: 'PUT', path: '/mounts/picks', body: MountPicksBody, res: State }),
  /** 把条目挪到别的分类 */
  category: endpoint({ method: 'PUT', path: '/mounts/category', body: MountCategoryBody, res: State }),
  /** 挂载，或把旧挂载换成新的、把坏了的重写一遍 */
  mount: endpoint({ method: 'POST', path: '/mounts/mount', body: MountBody, res: State }),
  unmount: endpoint({ method: 'POST', path: '/mounts/unmount', body: MountBody, res: State }),
  /** 全部卸下（卸载面板之前用）：手改过的不动，留在结果里 */
  unmountAll: endpoint({ method: 'POST', path: '/mounts/unmount-all', res: State }),
}
