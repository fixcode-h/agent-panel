/**
 * 每轮对话要带上的面板 MCP 库条目：全局的都带，按项目的只带项目「能力」里打开了的（capabilities.mcp）。
 * 按 CLI 过滤、换成参数在 invoke 里做（shared/mcp-library/inject.ts），这里只按项目挑。
 * 没有项目（Chat）时也带全局的：以前全局的写在 CLI 自己的配置里，Chat 里一样加载
 */
import type { Project } from '../../shared/schema.ts'
import { loadProjectMcp, type LibraryEntry } from './file.ts'

export async function projectMcpForRun(project: Pick<Project, 'capabilities'> | undefined): Promise<LibraryEntry[]> {
  const on = new Set(project?.capabilities?.mcp ?? [])
  return Object.values(await loadProjectMcp()).filter((e) => e.activation === 'global' || on.has(e.server.name))
}
