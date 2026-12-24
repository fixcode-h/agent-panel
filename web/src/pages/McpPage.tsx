import { t } from '@shared/i18n'
import { PageFrame } from '@/components/library/parts'
import { McpTools } from '@/components/library/mcp/McpTools'
import { CustomToolsBlock } from '@/components/projects/caps/tools/CustomToolsBlock'
import { useCustomTools } from '@/components/projects/caps/tools/use-custom-tools'

/**
 * 图标栏的「MCP 工具」页：列表和增删改在 McpTools（设置 →「MCP」→「你装的 MCP」也用它）。2026-12-10 曾并进设置只留跳转，12-11 用户要求放回图标栏整页。
 * 下面接着列全局的自建工具（ADR 0082）：它们也经面板的 MCP 交给 Agent，和项目「技能与 MCP → 工具」是同一套组件
 */
export function McpPage() {
  const ct = useCustomTools(undefined)
  return (
    <McpTools
      frame={(add, body) => (
        <PageFrame
          title={t('MCP 工具')}
          intro={t(
            'MCP 工具让 Agent 能连上外部的服务和数据（文档、数据库、浏览器…）。在这里装的存在面板里，面板启动 Agent 时带过去：「全局」的所有项目都带，「按项目生效」的只在项目设置「能力」里打开了它的项目里带。交给哪个 Agent 由右边的开关决定；勾上「外面也用」，不经面板打开那个 Agent 时也有。Agent 自己配置里已有的也会列出来，只读，可以收进面板。',
          )}
          actions={add}
        >
          {body}
          <div className="mt-4 flex flex-col gap-3 border-t pt-6">
            <CustomToolsBlock ct={ct} q="" inProject={false} />
          </div>
        </PageFrame>
      )}
    />
  )
}
