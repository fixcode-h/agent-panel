import { useEffect, useRef } from 'react'
import type { Agent, Workflow } from '@shared/schema'
import { api } from '@/lib/api'
import { usePlugins } from '@/plugins/registry'

/**
 * 插件带的角色和工作流（ADR 0059）由服务端在装上、升级、打开插件时建好：网页的角色表是启动时取的一份，
 * 不跟着重取的话，新版插件带来的角色（例如 UI 设计的「UI 设计」）在对话里显示成「无角色」，直到刷新页面。
 * 插件表（id、版本、开关）一变就重取角色和工作流；第一次加载由 DataProvider 自己取，这里跳过
 */
export function usePluginContentSync(setAgents: (a: Agent[]) => void, setWorkflows: (w: Workflow[]) => void) {
  const { rows, loaded } = usePlugins()
  const sig = loaded ? rows.map((r) => `${r.manifest.id}@${r.manifest.version}:${r.enabled ? 1 : 0}`).join('|') : ''
  const last = useRef<string | null>(null)
  useEffect(() => {
    if (!loaded) return
    const first = last.current === null
    last.current = sig
    if (first) return
    api.agents().then(setAgents, () => {})
    api.workflows().then(setWorkflows, () => {})
  }, [sig, loaded, setAgents, setWorkflows])
}
