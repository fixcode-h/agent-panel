/**
 * 「面板清掉了以前放在面板外的东西」的报告（ADR 0104 的迁移）：升级后面板不再往 CLI 目录放东西，
 * 旧版本放进去的清一次，清了什么、留了什么记在这里，界面上提示一次。
 */
import { z } from 'zod'

export const CleanupItem = z.object({
  /**
   * global-doc 写进 CLI 全局文件的全局说明；hook-trust CLI 配置里面板钩子的信任条目；skill-copy 以前复制到数据目录的自带技能；
   * api-provider CLI 配置里面板写的自定义 API 提供方；mcp-copy CLI 配置里面板写的 MCP 库条目（这两样现在启动时带，ADR 0104 四期）；
   * retired-skill 用户装到 Agent 的技能里已经下线的（不是旧版本乱放的，提示另有一套说法，见 retiredOnly）
   */
  kind: z.enum(['global-doc', 'hook-trust', 'skill-copy', 'api-provider', 'mcp-copy', 'retired-skill']),
  /** 完整路径（hook-trust 是配置文件的路径） */
  path: z.string(),
  /** removed 删掉了；restored 删掉并把当初备份的用户文件换了回去；trashed 用户改过，挪进了回收站；kept 用户改过，留在原处没动 */
  result: z.enum(['removed', 'restored', 'trashed', 'kept']),
  /** 这一项还有几条（hook-trust：清了几条信任） */
  count: z.number().optional(),
  /** 接替它的技能（retired-skill）：没有接替的、挪走了旧的又没装上接替的（那个 Agent 已经删掉）不写 */
  into: z.string().optional(),
  /** 接替的那个早就在那里、又不是现在这一版：面板不替用户更新（ADR 0104），并进去的内容要用户自己更新后才有 */
  stale: z.boolean().optional(),
})
export type CleanupItem = z.infer<typeof CleanupItem>

/** 这次报告里只有下线的技能：不能说成「清理了以前放在 Agent 目录里的内容」，那些是用户自己点了装的 */
export const retiredOnly = (items: readonly CleanupItem[]) =>
  items.length > 0 && items.every((i) => i.kind === 'retired-skill')
