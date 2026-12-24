/**
 * 面板外的会话用的 id（ADR 0114）：外面的 Claude Code、Codex 调面板的工具时没有面板对话，用它当 taskId，
 * 同一个会话一直不变，插件按它记账（谁改的、撤回谁的）不用改。只含字母数字和 `-`，能当文件名。
 * 面板对话的 id 是服务端发的随机 UUID，撞不上
 */
import { getCli } from '../clis.ts'
import { t } from '../i18n.ts'

const PREFIX = 'ext-'

export const externalId = (cli: string, session: string) =>
  `${PREFIX}${cli}-${session.replace(/[^A-Za-z0-9-]/g, '').slice(0, 64)}`

/** 拿 taskId 去读对话之前先问它：外面的会话读不到对话 */
export const isExternalId = (id: string) => id.startsWith(PREFIX)

/** 给人看的：外面的 Codex（a1b2c3）。取会话号的末尾：Codex 的会话号开头是时间，几个小时里开的几个都一样 */
export function externalName(id: string): string {
  const [cli = '', ...rest] = id.slice(PREFIX.length).split('-')
  return t('外面的 {cli}（{id}）', { cli: getCli(cli)?.name ?? cli, id: rest.join('').slice(-6) })
}

/** 两家的完整名字是 mcp__plugin_agent-panel_panel-tools__<名字>，模型接口限 64 个字符 */
export const TOOL_NAME_MAX = 27
