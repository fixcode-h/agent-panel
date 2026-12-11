import { t } from '@shared/i18n'
import { PageFrame } from '@/components/library/parts'
import { McpTools } from '@/components/library/mcp/McpTools'

/** 图标栏的「MCP 工具」页：列表和增删改在 McpTools（设置 →「MCP」→「你装的 MCP」也用它）。2026-12-10 曾并进设置只留跳转，12-11 用户要求放回图标栏整页 */
export function McpPage() {
  return (
    <McpTools
      frame={(add, body) => (
        <PageFrame
          title={t('MCP 工具')}
          intro={t(
            'MCP 工具让 Agent 能连上外部的服务和数据（文档、数据库、浏览器…）。「全局」的直接写进各个 Agent 自己的配置文件，所有项目都加载；「按项目生效」的只在项目设置「能力」里打开了它的项目里，每轮对话交给 Agent。装在哪个 Agent 里由右边的开关决定；用 Agent 自己的命令装的也会列出来。',
          )}
          actions={add}
        >
          {body}
        </PageFrame>
      )}
    />
  )
}
