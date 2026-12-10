import { useEffect } from 'react'
import { useNav } from '@/lib/data'
import { homeRoute } from '@/components/layout/Sidebar'
import { mcpPageId, MINE } from '@/components/settings/mcp/McpNav'

/**
 * 以前图标栏的「MCP 工具」页：和设置 →「MCP」→「你装的 MCP」是同一个组件，2026-12-10 只留设置里那一处（用户定）。
 * 旧地址 #/mcp 和书签照样能用：回到上次的会话页，打开设置里的那一页
 */
export function McpPage() {
  const { go, openSettings } = useNav()
  useEffect(() => {
    go(homeRoute())
    openSettings(mcpPageId(MINE))
    // 只在打开这个旧地址时转一次；go、openSettings 每次渲染都是新的
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return null
}
