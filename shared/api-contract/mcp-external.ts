/**
 * 面板外的 Agent 用插件 MCP 的接口契约（ADR 0098，写法见 ./define.ts）。
 * 正式后端 server/mcp-library/external.ts；演示版没有登记的来源，取不到时界面整节不显示
 */
import { z } from 'zod'
import type { ExternalMcpView } from '../mcp-library/external.ts'
import type { ManualInstall } from '../mcp-library/manual.ts'
import { endpoint, shaped } from './define.ts'

const View = shaped<ExternalMcpView>(
  z.looseObject({ name: z.string(), clis: z.array(z.unknown()), clients: z.array(z.unknown()) }),
)
const Manual = shaped<{ manual: ManualInstall[] }>(z.looseObject({ manual: z.array(z.unknown()) }))

export const mcpExternalContract = {
  /** 一个来源在各 CLI 里装没装、有哪些接入方 */
  view: endpoint({ method: 'GET', path: '/mcp-external/:source', res: View }),
  /** 一键装进一个 CLI：发新凭据写进它的全局配置 */
  install: endpoint({
    method: 'POST',
    path: '/mcp-external/:source/install',
    body: z.object({ cli: z.string() }),
    res: View,
  }),
  /** 手动安装：发新凭据，返回各 CLI 的命令和配置片段，不写文件 */
  manual: endpoint({
    method: 'POST',
    path: '/mcp-external/:source/manual',
    body: z.object({ name: z.string() }),
    res: shaped<{ manual: ManualInstall[]; client: ExternalMcpView['clients'][number]; view: ExternalMcpView }>(
      z.looseObject({ manual: z.array(z.unknown()), client: z.looseObject({}), view: z.looseObject({}) }),
    ),
  }),
  /** 已有接入方的配置再拿一次 */
  clientManual: endpoint({ method: 'GET', path: '/mcp-external/:source/clients/:id/manual', res: Manual }),
  revoke: endpoint({
    method: 'POST',
    path: '/mcp-external/:source/clients/:id/revoke',
    body: z.object({}),
    res: View,
  }),
}
