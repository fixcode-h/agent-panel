import type { McpEntry, McpServer } from '@shared/library'
import type { ProjectMcpOverview } from '@shared/projects/mcp'
import { t } from '@shared/i18n'
import { api } from '@/lib/api'
import { McpEntryDialog } from '@/components/library/mcp/McpEntryDialog'

/** 项目「技能与 MCP」页的编辑弹窗：表单和「MCP 工具」页是同一份，保存走项目接口，AI 排查走页面通用的「AI 处理」 */
export function McpEditDialog({
  entry,
  data,
  projectId,
  onClose,
  onSaved,
  onDiagnose,
}: {
  entry?: McpEntry
  data: ProjectMcpOverview
  projectId: string
  onClose: () => void
  onSaved: (d: ProjectMcpOverview) => void
  onDiagnose: (server: McpServer, error: string) => void
}) {
  return (
    <McpEntryDialog
      entry={entry}
      data={data}
      clisLabel={t('装进哪些 Agent')}
      test={(server) => api.testProjectMcp(projectId, server)}
      save={async (server, clis) =>
        onSaved(await api.saveProjectMcp(projectId, entry ? 'update' : 'create', server, clis))
      }
      onDiagnose={(d) => onDiagnose(d.server, d.error)}
      onClose={onClose}
    />
  )
}
