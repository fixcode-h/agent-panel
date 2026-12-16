/**
 * 「面板清掉了以前放在面板外的东西」的报告（ADR 0104 的迁移）：升级后面板不再往 CLI 目录放东西，
 * 旧版本放进去的清一次，清了什么、留了什么记在这里，界面上提示一次。
 */
import { z } from 'zod'

export const CleanupItem = z.object({
  /** global-doc 写进 CLI 全局文件的全局说明；hook-trust CLI 配置里面板钩子的信任条目；skill-copy 以前复制到数据目录的自带技能 */
  kind: z.enum(['global-doc', 'hook-trust', 'skill-copy']),
  /** 完整路径（hook-trust 是配置文件的路径） */
  path: z.string(),
  /** removed 删掉了；restored 删掉并把当初备份的用户文件换了回去；trashed 用户改过，挪进了回收站；kept 用户改过，留在原处没动 */
  result: z.enum(['removed', 'restored', 'trashed', 'kept']),
  /** 这一项还有几条（hook-trust：清了几条信任） */
  count: z.number().optional(),
})
export type CleanupItem = z.infer<typeof CleanupItem>
