import { t } from '@shared/i18n'
import { MountList } from './MountList'
import { SharedDocEditor } from './SharedDocEditor'

/**
 * 「挂载到 Agent」（ADR 0108）：让不经面板启动的 Agent（桌面版 Codex、终端里的 Claude Code）也读面板的通用约定和技能。
 * 约定和技能都留在面板自己的目录里；挂载只在那个 Agent 的全局说明里写一段指过来的指引，卸下就删掉这一段。
 */
export function MountsSection() {
  return (
    <div className="flex flex-col">
      <p className="text-body leading-relaxed text-subtle">
        {t(
          '想在面板外直接运行的 Agent（桌面版 Codex、终端里的 Claude Code）里也用面板的通用约定和技能，就把面板挂上去。约定和技能都留在面板自己的目录里，挂载只在那个 Agent 的全局说明里写一小段，指到面板目录的 AGENTS.md；卸下就删掉这一段。MCP 工具不在这里处理。',
        )}
      </p>
      <MountList />
      <SharedDocEditor />
    </div>
  )
}
