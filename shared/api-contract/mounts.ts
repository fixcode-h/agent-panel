/** 「挂载到 Agent」的接口契约（ADR 0108、0113、0114、0115，写法见 ./define.ts）。正式后端 server/mounts/api.ts */
import { z } from 'zod'
import type { AutostartState } from '../autostart/schema.ts'
import type { PermRow } from '../external/perms.ts'
import type { CompanionRow } from '../mounts/companions.ts'
import { PermLevel } from '../mounts/meta.ts'
import type { ProjectGuide } from '../mounts/project-guide.ts'
import {
  CompanionBody,
  MountBody,
  MountCategoryBody,
  MountPicksBody,
  ProjectGuideBody,
  type MountsState,
} from '../mounts/schema.ts'
import { endpoint, shaped } from './define.ts'

const State = shaped<MountsState>(
  z.looseObject({ dir: z.string(), items: z.array(z.unknown()), agents: z.array(z.unknown()) }),
)

const Perms = shaped<{ rows: PermRow[] }>(z.object({ rows: z.array(z.unknown()) }))
const Autostart = shaped<AutostartState>(z.looseObject({ supported: z.boolean(), on: z.boolean() }))
const Companions = shaped<{ list: CompanionRow[] }>(z.object({ list: z.array(z.unknown()) }))
const Guide = shaped<ProjectGuide>(z.looseObject({ projectId: z.string(), file: z.string(), text: z.string() }))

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
  /** 「外面能做什么」：能出现的行都给，页面按勾着的工具组过滤 */
  perms: endpoint({ method: 'GET', path: '/mounts/perms', res: Perms }),
  /**
   * 改一行；level 为 null 恢复默认。下面两个 PUT 只收面板页面发来的（server/http-guards.ts 的 fromPanelPage），
   * 不然外面的 Agent 一句 curl 就能把「先问」改成「直接做」
   */
  setPerm: endpoint({
    method: 'PUT',
    path: '/mounts/perms',
    body: z.object({ id: z.string().min(1), level: PermLevel.nullable() }),
    res: Perms,
  }),
  /** 开机自动启动面板 */
  autostart: endpoint({ method: 'GET', path: '/mounts/autostart', res: Autostart }),
  setAutostart: endpoint({
    method: 'PUT',
    path: '/mounts/autostart',
    body: z.object({ on: z.boolean() }),
    res: Autostart,
  }),
  /** 和插件一起用的独立工具（UEToVS、EmmyLua……）：装没装、各 Agent 接没接 */
  companions: endpoint({ method: 'GET', path: '/mounts/companions', res: Companions }),
  /** 接上或取消；回整份新的 */
  setCompanion: endpoint({ method: 'POST', path: '/mounts/companions', body: CompanionBody, res: Companions }),
  /** 项目 AGENTS.md 里的那一段指路，查询参数 projectId */
  projectGuide: endpoint({ method: 'GET', path: '/mounts/project-guide', res: Guide }),
  setProjectGuide: endpoint({ method: 'POST', path: '/mounts/project-guide', body: ProjectGuideBody, res: Guide }),
}
