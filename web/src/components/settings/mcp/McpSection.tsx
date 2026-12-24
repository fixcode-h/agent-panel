import { Plug } from 'lucide-react'
import { t } from '@shared/i18n'
import { McpTools } from '@/components/library/mcp/McpTools'
import { EmptyPanel } from '@/components/ui/empty-panel'
import { CapabilityServerHeader } from '@/components/ui/capability-server-header'
import { MCP, MINE, mcpPageId } from './McpNav'
import { McpOverview } from './McpOverview'
import { McpSourcePage } from './McpSourcePage'
import { useMcpCatalog } from './mcp-store'

/** 设置 →「MCP」的内容区：总览、一个来源的页、你装的 MCP（设计稿：MCP能力菜单） */
export function McpSection({ section, onSection }: { section: string; onSection: (id: string) => void }) {
  const { data, loading } = useMcpCatalog()
  if (section === MCP) return <McpOverview onSection={onSection} />
  if (section === mcpPageId(MINE)) return <MinePage n={data?.mine} />
  const src = data?.sources.find((s) => mcpPageId(s.id) === section)
  if (!src) return loading ? null : <EmptyPanel size="md">{t('这个插件已经关掉了')}</EmptyPanel>
  return <McpSourcePage s={src} />
}

/** 你自己装的 MCP：直接在这里列出来、能开关和增删改（用户 2026-12-06），和图标栏的「MCP 工具」页是同一份 */
function MinePage({ n }: { n?: number }) {
  return (
    <McpTools
      frame={(add, body) => (
        <div className="flex max-w-[960px] flex-col gap-4 pt-1">
          <CapabilityServerHeader
            icon={Plug}
            name={t('你装的 MCP')}
            meta={n === undefined ? undefined : t('{n} 个', { n })}
            summary={t(
              '你自己装的 MCP 服务：在面板里加的存在面板里，启动 Agent 时带过去；各 Agent 自己配置里的（用 claude mcp add 这类加的）也列在这里，只读。工具说明由服务自己提供，面板不改写。',
            )}
          />
          <div className="flex justify-end">{add}</div>
          {body}
        </div>
      )}
    />
  )
}
