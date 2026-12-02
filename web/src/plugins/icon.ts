import {
  Box,
  Film,
  Gamepad2,
  ImageIcon,
  LayoutTemplate,
  Package,
  Puzzle,
  Sheet,
  Workflow,
  type LucideIcon,
} from 'lucide-react'
import { AGENT_ICONS } from '@/lib/agent-icons'

/** 清单里的 icon：角色图标之外再认几个插件常用的；不认识的用拼图（设置左栏和插件页共用，单独成文件免得左栏拖进插件页的依赖） */
const EXTRA_ICONS: Record<string, LucideIcon> = {
  box: Box,
  film: Film,
  gamepad: Gamepad2,
  image: ImageIcon,
  // 包装插件（ADR 0068）：识别器默认 package，archify 的配方用 layout-template
  'layout-template': LayoutTemplate,
  package: Package,
  puzzle: Puzzle,
  table: Sheet,
  workflow: Workflow,
}
export const pluginIcon = (name: string) => EXTRA_ICONS[name] ?? AGENT_ICONS.find((i) => i.id === name)?.icon ?? Puzzle
