/**
 * 工具网关（ADR 0084）的接口契约：设置 →「Agent 工具」的调用记录、统计、网关开关和各能力的路。
 * 服务端 server/tool-gateway/api.ts；新记录经页面事件流（tool-call）推给页面
 */
import { z } from 'zod'
import { endpoint } from './define.ts'
import { GatewayStats } from '../tool-gateway/stats.ts'
import { CallRecord, CAPABILITY_IDS } from '../tool-gateway/types.ts'

export const CallPage = z.object({
  items: z.array(CallRecord),
  total: z.number(),
  offset: z.number(),
  hasMore: z.boolean(),
  /** 记录里出现过的对话（筛选下拉用），新的在前 */
  tasks: z.array(z.object({ id: z.string(), title: z.string() })),
})
export type CallPage = z.infer<typeof CallPage>

/** 网关开不开：关掉就不记调用，改完也不自动校验 */
export const GatewaySettingsView = z.object({ enabled: z.boolean() })
export type GatewaySettingsView = z.infer<typeof GatewaySettingsView>

/** 一个能力有哪几条路、各自现在的状态（find 取能力路由的来源状态，校验列能用的自建工具） */
export const CapabilityView = z.object({
  id: z.enum(CAPABILITY_IDS),
  label: z.string(),
  summary: z.string(),
  routes: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      state: z.enum(['ready', 'starting', 'down']),
      why: z.string().optional(),
    }),
  ),
  /** 最近的调用记录里归它的有几次 */
  calls: z.number(),
})
export type CapabilityView = z.infer<typeof CapabilityView>

export const toolGatewayContract = {
  /** 查询参数：projectId、taskId、decision、capability、q、offset、limit */
  calls: endpoint({ method: 'GET', path: '/tool-gateway/calls', res: CallPage }),
  /** 查询参数：projectId、n（最近几条，默认 200） */
  stats: endpoint({ method: 'GET', path: '/tool-gateway/stats', res: GatewayStats }),
  settings: endpoint({ method: 'GET', path: '/tool-gateway/settings', res: GatewaySettingsView }),
  setSettings: endpoint({
    method: 'PUT',
    path: '/tool-gateway/settings',
    body: GatewaySettingsView,
    res: GatewaySettingsView,
  }),
  /** 查询参数 projectId：查找的路按这个项目问（插件登记的路、项目接的服务） */
  capabilities: endpoint({ method: 'GET', path: '/tool-gateway/capabilities', res: z.array(CapabilityView) }),
}
