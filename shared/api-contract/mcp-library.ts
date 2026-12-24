/**
 * MCP 工具库的接口契约（写法见 ./define.ts；服务端 /mcp-tools/* 是面板全局的库，/project-mcp/* 是按项目的）。
 * 工具目录在 ./mcp-catalog.ts，面板外的 CLI 配置在 ./mcp-external.ts
 */
import { z } from 'zod'
import { McpServer } from '../library.ts'
import type { McpOverview, McpTestResult } from '../library.ts'
import type { ProjectMcpImportResult, ProjectMcpOverview } from '../projects/mcp.ts'
import { endpoint, shaped } from './define.ts'

const OverviewShape = z.looseObject({
  clis: z.array(z.looseObject({ id: z.string(), name: z.string(), file: z.string() })),
  servers: z.array(z.looseObject({})),
})
const Overview = shaped<McpOverview>(OverviewShape)
/**
 * 环境变量、请求头里的令牌只给末四位（••••1234，shared/setting-fields/secrets.ts）；保存、测试连接时没动过的原样交回来，
 * 服务端换成存着的原文，对不上的报错
 */
const Test = shaped<McpTestResult>(z.looseObject({ ok: z.boolean(), tools: z.array(z.looseObject({})) }))

/**
 * 保存时写明是新建还是修改：新建遇到同名报错。不写就报错，不按「库里有没有这个名字」猜——
 * 项目页的「添加」以前就是这样把同名的全局工具连令牌一起盖掉的
 */
export const McpSaveMode = z.enum(['create', 'update'])
export type McpSaveMode = z.infer<typeof McpSaveMode>

export const mcpToolsContract = {
  list: endpoint({ method: 'GET', path: '/mcp-tools', res: Overview }),
  /** activation 不给时保持原来的生效方式；previous 是改之前的条目，服务端用它认出以前写进 Agent 配置的那份 */
  save: endpoint({
    method: 'PUT',
    path: '/mcp-tools/:name',
    body: z.object({
      mode: McpSaveMode,
      server: McpServer,
      clis: z.array(z.string()),
      activation: z.enum(['global', 'project']).optional(),
      previous: McpServer.optional(),
    }),
    res: Overview,
  }),
  remove: endpoint({ method: 'DELETE', path: '/mcp-tools/:name', res: Overview }),
  /** Agent 自己配置里的条目移到面板的 MCP 库（全局生效） */
  adopt: endpoint({ method: 'POST', path: '/mcp-tools/:name/adopt', body: z.object({}), res: Overview }),
  test: endpoint({ method: 'POST', path: '/mcp-tools/test', body: McpServer, res: Test }),
}

const ProjectOverviewShape = OverviewShape.extend({
  path: z.string(),
  detected: z.array(z.looseObject({})),
  errors: z.array(z.looseObject({ file: z.string(), error: z.string() })),
})
const ProjectOverview = shaped<ProjectMcpOverview>(ProjectOverviewShape)

/** 这几个接口都带查询参数 projectId */
export const projectMcpContract = {
  list: endpoint({ method: 'GET', path: '/project-mcp', res: ProjectOverview }),
  save: endpoint({
    method: 'PUT',
    path: '/project-mcp/:name',
    body: z.object({ mode: McpSaveMode, server: McpServer, clis: z.array(z.string()) }),
    res: ProjectOverview,
  }),
  remove: endpoint({ method: 'DELETE', path: '/project-mcp/:name', res: ProjectOverview }),
  /** file 写的是项目里识别到的那一条在哪个文件（ProjectMcpDetected.file），不写是测面板库里的 */
  test: endpoint({
    method: 'POST',
    path: '/project-mcp/test',
    body: McpServer.extend({ file: z.string().optional() }),
    res: Test,
  }),
  import: endpoint({
    method: 'POST',
    path: '/project-mcp/import',
    body: z.object({
      items: z.array(
        z.object({
          file: z.string(),
          name: z.string(),
          clis: z.array(z.string()).optional(),
          toProject: z.boolean().optional(),
        }),
      ),
    }),
    res: shaped<ProjectMcpImportResult>(
      z.looseObject({
        overview: ProjectOverviewShape,
        done: z.array(z.looseObject({})),
        skipped: z.array(z.looseObject({})),
      }),
    ),
  }),
}
