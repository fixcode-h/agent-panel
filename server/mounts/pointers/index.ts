/**
 * 往 Agent 自己的配置里写指向、照账撤（ADR 0113）。对外就这几个；挂载目录里的内容、发凭据、记账在上一层
 */
export { applyWrites, undoWrites, type PointResult } from './apply.ts'
export { hooksInline } from './hook-tables.ts'
export { inspectWrites, plannedWrites, takenServers } from './inspect.ts'
export type { PointInput } from './types.ts'
