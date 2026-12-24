import { useState, type ReactNode } from 'react'
import { Ban, Check } from 'lucide-react'
import { type Agent } from '@shared/schema'
import { useData } from '@/lib/data'
import { Popover, PopoverClose, PopoverContent, PopoverTrigger, menuItem } from '@/components/ui/menu'
import { MenuSearch } from '@/components/ui/menu-search'
import { AgentAvatar } from './AgentAvatar'
import { useAgentView } from '@/lib/agent-view'
import { t } from '@shared/i18n'
import { listableAgents } from '@shared/builtin/core'
import { scopeOf, type RoleScope } from '@shared/conv-mode'
import { unfolded } from '@shared/builtin/folded'
import { FoldedNote } from '@/components/layout/FoldedGroup'

/** 从已有 Agent 中选一个，按分类分组，可搜索；只列一类角色（ADR 0038：Agent 角色和 Chat 角色各自只在对应模式用） */
export function AgentPicker({
  scope = 'agent',
  exclude = [],
  onPick,
  onNone,
  noneLabel,
  noneHint,
  selected,
  tag,
  footer,
  children,
  align,
}: {
  /** 列哪一类：工作流团队、挂载、项目里都是 Agent 角色（默认）；Chat 页、Chat 角色的引入是 Chat 角色 */
  scope?: RoleScope
  exclude?: string[]
  onPick: (a: Agent) => void
  /** 选「无」：不用 Agent 角色，直接用 CLI */
  onNone?: () => void
  noneLabel?: string
  /** 「无」那一项下面的小字 */
  noneHint?: string
  /** 现在选中的角色 id（空字符串是「无」）：那一项打勾 */
  selected?: string
  /** 角色名后的小标（例如「项目默认」） */
  tag?: (a: Agent) => string | undefined
  /** 列表下面的一句说明 */
  footer?: ReactNode
  children: React.ReactNode
  align?: 'start' | 'end'
}) {
  const { modelOf } = useAgentView()
  const { agents, categories } = useData()
  const [q, setQ] = useState('')
  const all = listableAgents(agents).filter(
    (a) => scopeOf(a) === scope && !exclude.includes(a.id) && a.name.toLowerCase().includes(q.trim().toLowerCase()),
  )
  // 收起的只在搜名字时列出来（shared/builtin/folded.ts）
  const pool = q.trim() ? all : unfolded(all, selected)
  const groups = [
    ...categories.filter((c) => c.scope !== 'workflow').map((c) => ({ id: c.id, name: c.name })),
    { id: '', name: t('未分类') },
  ]
    .map((g) => ({ ...g, items: pool.filter((a) => a.categoryId === g.id) }))
    .filter((g) => g.items.length)

  return (
    <Popover onOpenChange={(o) => o && setQ('')}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent align={align} className="w-[300px]">
        <MenuSearch value={q} onChange={setQ} placeholder={t('搜索角色')} />
        <div className="max-h-72 overflow-y-auto">
          {onNone && (
            <PopoverClose className={menuItem} onClick={onNone}>
              <span className="grid h-6 w-6 shrink-0 place-items-center rounded-md bg-field text-xs text-subtle">
                {noneHint ? <Ban className="h-3.5 w-3.5" /> : '—'}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{noneLabel || t('无角色，直接用 Agent')}</span>
                {noneHint && <span className="truncate text-caption text-subtle">{noneHint}</span>}
              </span>
              {selected === '' && <Check className="h-4 w-4 shrink-0 text-accent-text" />}
            </PopoverClose>
          )}
          {groups.map((g) => (
            <div key={g.id || 'none'}>
              <div className="px-2.5 pt-2 pb-1 text-xs text-subtle">{g.name}</div>
              {g.items.map((a) => (
                <PopoverClose key={a.id} className={menuItem} onClick={() => onPick(a)}>
                  <AgentAvatar icon={a.icon} cli={a.cli} model={a.model} size="sm" dim={!a.enabled} />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate">{a.name}</span>
                      {tag?.(a) && (
                        <span className="shrink-0 rounded-md bg-accent-soft px-1.5 text-caption text-accent-text">
                          {tag(a)}
                        </span>
                      )}
                    </span>
                    <span className="truncate font-mono text-caption text-subtle">{modelOf(a)}</span>
                  </span>
                  {selected === a.id && <Check className="h-4 w-4 shrink-0 text-accent-text" />}
                </PopoverClose>
              ))}
            </div>
          ))}
          <FoldedNote search hidden={all.length - pool.length} />
          {groups.length === 0 && all.length === pool.length && (
            <p className="px-2.5 py-3 text-xs text-subtle">{t('没有可选的角色，先去角色页面创建')}</p>
          )}
        </div>
        {footer && (
          <p className="mt-1 border-t border-line px-2.5 pt-2 pb-1 text-caption leading-relaxed text-subtle">
            {footer}
          </p>
        )}
      </PopoverContent>
    </Popover>
  )
}
