import { ChevronDown } from 'lucide-react'
import type { Agent } from '@shared/schema'
import { scopeOf } from '@shared/conv-mode'
import { t } from '@shared/i18n'
import { useData } from '@/lib/data'
import { AgentPicker } from '@/components/agents/AgentPicker'

/**
 * 项目里新建对话时换一个主对话角色（ADR 0089）：默认用项目设置的角色，这一个对话可以换成「全能」这类别的父对话角色，
 * 同一个项目里协调器和全能的对话可以混用。只列能当父对话的角色（canDelegate），派出去干活的角色不能当主对话选。
 * 开关「使用项目设置的角色」关着时不显示（那时不用角色）
 */
export function ProjectRoleChip({
  agent,
  onPick,
  className,
}: {
  /** 现在这个对话会用的角色 */
  agent: Agent | undefined
  onPick: (a: Agent) => void
  className: string
}) {
  const { agents } = useData()
  const exclude = agents.filter((a) => scopeOf(a) !== 'agent' || !a.canDelegate || !a.enabled).map((a) => a.id)
  return (
    <AgentPicker exclude={exclude} onPick={onPick}>
      <button
        type="button"
        aria-label={t('换主对话角色')}
        title={t('这个对话用的主对话角色，默认是项目设置的；开始后不能再改')}
        className={className}
      >
        <span className="max-w-32 truncate">{agent?.name ?? t('无角色')}</span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-60" />
      </button>
    </AgentPicker>
  )
}
