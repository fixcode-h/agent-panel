/**
 * 按一次 CLI 调用开网关：dispatch.ts 只调这一个函数，项目事实（自建工具、已知的外部 MCP 服务）在这里接好。
 * 网关开关存在 hooks.json（HooksData.gateway），和内置钩子的设置同一份
 */
import type { HooksData } from '../../shared/hooks/defs.ts'
import { getCli } from '../../shared/clis.ts'
import { customToolSigs } from '../../shared/custom-tools/match.ts'
import type { ToolEntry } from '../../shared/custom-tools/schema.ts'
import { usable } from '../../shared/custom-tools/schema.ts'
import { resolveMcpTool } from '../../shared/mcp-catalog/tool-params.ts'
import { listTools } from '../custom-tools/store.ts'
import { knownExternalServers } from '../mcp-catalog/external-titles.ts'
import { openGateway, type Gateway } from './gateway.ts'
import type { VerifyTool } from './verify/run.ts'

const entriesOf = (projectId: string): Promise<ToolEntry[]> =>
  listTools(projectId || undefined)
    .then((r) => r.entries)
    .catch(() => [])

const verifyTools = (entries: ToolEntry[]): VerifyTool[] =>
  usable(entries).map((e) => ({ tool: e.tool!, scope: e.scope }))

/** 这个项目能用的自建工具，改完自动校验从里面挑：面板的对话和面板外的自动保护（ADR 0115）用同一份 */
export const verifyToolsOf = async (projectId: string): Promise<VerifyTool[]> => verifyTools(await entriesOf(projectId))

export function gatewayForCall(
  c: {
    task: { id: string; title: string }
    project: { id?: string }
    cliId: string
    /** 这次调用的工作目录（独立分支里是分支目录）：改过的文件按它算，校验工具在它下面跑 */
    cwd: string
  },
  data: HooksData,
): Gateway | undefined {
  const projectId = c.project.id ?? ''
  // 自建工具表一轮只读一次：认能力、改完校验都用这一份
  let entries: Promise<ToolEntry[]> | undefined
  const tools = () => (entries ??= entriesOf(projectId))
  return openGateway({
    mode: data.gateway.mode,
    task: { id: c.task.id, title: c.task.title },
    projectId,
    cliId: c.cliId,
    spec: getCli(c.cliId)?.hooks,
    claimCtx: async () => ({ customTools: customToolSigs(await tools()) }),
    resolveMcp: async (name, input) => resolveMcpTool(name, input, await knownExternalServers()),
    verify: {
      where: { projectId: projectId || undefined, root: c.cwd },
      tools: async () => verifyTools(await tools()),
    },
  })
}
