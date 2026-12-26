import type { DirInfo } from '@shared/schema'
import { t } from '@shared/i18n'

/** 底栏「创建 / 确认」旁边那句话，点了去能处理的那一页 */
export interface SaveHint {
  text: string
  section: string
}

/**
 * 新建的项目要有能用的目录才让创建：没有目录的项目跑不了对话。检查接口自己出错时（dir 是 null）不拦，由创建那一步报错。
 * 已有项目的目录后来被删、被挪走时照样能改设置（不然连目录都改不回来）。
 */
export const dirReady = (isNew: boolean, path: string, dir: DirInfo | null | undefined) =>
  !isNew || (!!path.trim() && (dir === null || (!!dir?.exists && dir.isDir)))

/**
 * 存不了的先说差什么；都齐了、只是没做过 AI 初始化的，提醒一句，不拦着存
 * （用户 2026-12-26：没有初始化也能创建，只是提示需要初始化）。
 */
export function saveHint({
  isNew,
  name,
  path,
  dir,
  hasWorkflow,
  initialized,
}: {
  isNew: boolean
  name: string
  path: string
  /** undefined：还在检查 */
  dir: DirInfo | null | undefined
  /** 有实际会用的默认工作流 */
  hasWorkflow: boolean
  /** 做过 AI 初始化，或者目录里已有初始化写好的文档 */
  initialized: boolean
}): SaveHint | null {
  if (!hasWorkflow) return { text: t('请为项目选择子对话默认工作流'), section: 'workflows' }
  if (isNew && !path.trim()) return { text: t('先选好本地目录。'), section: 'general' }
  // 目录还没检查完：等结果出来再说，免得输入路径时提示来回闪
  if (isNew && dir === undefined) return null
  if (!dirReady(isNew, path, dir)) return { text: t('目录不存在或不是文件夹'), section: 'general' }
  if (!name.trim()) return { text: t('名称不能为空'), section: 'general' }
  if (!initialized) return { text: t('还没有 AI 初始化，建议做一次'), section: 'init' }
  return null
}
