import { useCallback, useEffect, useState } from 'react'
import { agentSkillsContract as K } from '@shared/api-contract/agent-skills'
import type { AgentSkillInfo } from '@shared/skills/agent-install'
import { call } from '@/lib/api/call'

/**
 * 一个技能装到各 Agent 的情况（契约 shared/api-contract/agent-skills.ts）：详情页的「装到 Agent」行和安装弹窗共用；
 * 装完、卸载完调 reload 重读，两边的状态才对得上
 */
export function useAgentSkill(name: string) {
  const [info, setInfo] = useState<AgentSkillInfo | null>(null)
  const [error, setError] = useState('')
  const reload = useCallback(
    () =>
      call(K.info, { params: { name } })
        .then((d) => {
          setInfo(d)
          setError('')
        })
        .catch((e) => setError((e as Error).message)),
    [name],
  )
  useEffect(() => {
    void reload()
  }, [reload])
  return { info, error, reload }
}

export const installSkillToAgent = (body: { skill: string; agent: string; force?: boolean }) =>
  call(K.install, { body })
export const uninstallSkillFromAgent = (body: { skill: string; agent: string }) => call(K.uninstall, { body })
