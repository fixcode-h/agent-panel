import { Bot, ChevronDown, Lock } from 'lucide-react'
import type { Agent } from '@shared/schema'
import { scopeOf } from '@shared/conv-mode'
import { t } from '@shared/i18n'
import { cn } from '@/lib/utils'
import { useData } from '@/lib/data'
import { AgentPicker } from '@/components/agents/AgentPicker'

/**
 * 项目里新建对话时选这个对话的主对话角色（ADR 0089）：默认用项目设置的角色，可以换成「全能」这类别的父对话角色，
 * 也可以选「无角色」直接和 Agent 对话（以前是前面单独一个机器人开关，用户 2026-12-11 去掉，并进下拉第一项）。
 * 只列能当父对话的角色（canDelegate），派出去干活的角色不能当主对话选。
 * 角色只在开始时选；Agent、模型、强度在后面的 ChatModelPicker 里随时能换，默认跟随这里选的角色
 */
export function ProjectRoleChip({
  agent,
  projectDefault,
  onPick,
  onNone,
  className,
}: {
  /** 现在这个对话会用的角色；undefined 是不用角色 */
  agent: Agent | undefined
  /** 项目设置的角色 id：下拉里标「项目默认」 */
  projectDefault?: string
  onPick: (a: Agent) => void
  onNone: () => void
  className: string
}) {
  const { agents } = useData()
  const exclude = agents.filter((a) => scopeOf(a) !== 'agent' || !a.canDelegate || !a.enabled).map((a) => a.id)
  return (
    <AgentPicker
      exclude={exclude}
      onPick={onPick}
      onNone={onNone}
      noneLabel={t('无角色')}
      noneHint={t('直接和 Agent 对话，不带角色设定')}
      selected={agent?.id ?? ''}
      tag={(a) => (a.id === projectDefault ? t('项目默认') : undefined)}
      footer={t('角色只能在开始前选，对话开始后不能再换。换角色时 Agent、模型、思考强度回到这个角色的设置。')}
    >
      <button
        type="button"
        aria-label={t('换主对话角色')}
        title={t('这个对话用的主对话角色，默认是项目设置的；开始后不能再改')}
        className={cn(className, agent ? 'text-fg' : 'text-muted')}
      >
        <Bot className="h-4 w-4 shrink-0" />
        <span className="max-w-32 truncate">{agent?.name ?? t('无角色')}</span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-60" />
      </button>
    </AgentPicker>
  )
}

/**
 * 对话开始后的角色：锁住、不能点，悬停说明为什么（角色只在开始时选，用户 2026-12-11）。
 * 后面紧跟着能换的 Agent / 模型 / 强度（ChatModelPicker），让人一眼分清哪个能换哪个不能
 */
export function RoleLockChip({ name, className }: { name: string; className?: string }) {
  return (
    <span
      data-role-lock=""
      title={t('角色在对话开始时选定，不能再换；Agent、模型、思考强度在后面随时能换')}
      className={cn(
        'inline-flex h-8 min-w-0 shrink items-center gap-1.5 rounded-lg px-2 text-body text-muted',
        className,
      )}
    >
      <Bot className="h-4 w-4 shrink-0" />
      <span className="max-w-32 truncate">{name}</span>
      <Lock className="h-3 w-3 shrink-0 opacity-50" />
    </span>
  )
}
