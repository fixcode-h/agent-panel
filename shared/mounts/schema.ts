/** 「挂载到 Agent」页的数据和接口入参（ADR 0108） */
import { z } from 'zod'
import type { MountStyle } from './block.ts'

/**
 * unmounted 没挂；mounted 挂着、块和面板写的一样；changed 块被手改过；
 * missing 账上挂着但文件里的块没了（用户自己删了）；stale 块是面板写的但和现在要写的不一样（数据目录挪了）
 */
export type MountStatus = 'unmounted' | 'mounted' | 'changed' | 'missing' | 'stale'

export interface MountRow {
  cli: string
  name: string
  /** 全局说明文件的完整路径（/ 分隔） */
  file: string
  style: MountStyle
  status: MountStatus
  /** 这个 Agent 的配置目录在不在（不在多半是没装） */
  installed: boolean
  /** 将要写入的那一段 */
  block: string
  /** 文件里现在的那一段（状态不是 mounted 时给界面对照） */
  current?: string
  /** 顶替了全局说明的文件（CLI 定义的 globalDocOverride，有内容才算）：这个 Agent 现在读不到面板的那一段 */
  overriddenBy?: string
  /** 挂载的时间 */
  at?: string
}

export const MountBody = z.object({
  cli: z.string().min(1),
  /** 块被手改过时也照做（界面先问过用户） */
  force: z.boolean().default(false),
})
export type MountBody = z.infer<typeof MountBody>
