/** 「外面能做什么」的一行（ADR 0114）：定义写在插件清单的 mount.perms，面板自己的在 shared/mounts/panel-groups.ts */
import type { PermLevel } from '../mounts/meta.ts'

export interface PermRow {
  /** 全名：<插件 id 或 panel>.<行 id>，例如 ue.exec、panel.write */
  id: string
  /** 这两句服务端已按界面语言取好 */
  label: string
  desc: string
  /** 属于谁：插件显示名，面板自己的写「面板」 */
  from: string
  level: PermLevel
  default: PermLevel
  /** 用得到它的工具组条目 id（tool:<插件>.<组>），页面按勾选过滤 */
  items: string[]
}

const RANK: Record<PermLevel, number> = { allow: 0, ask: 1, deny: 2 }

/**
 * 几行里最严的那一档：deny > ask > allow。一行都没有时按先问：
 * 工具没说清这次归哪一行，多问一次好过悄悄放行
 */
export const strictest = (a: readonly PermLevel[]): PermLevel =>
  a.length ? a.reduce((x, y) => (RANK[y] > RANK[x] ? y : x)) : 'ask'
