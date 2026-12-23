import { useState, type ReactNode } from 'react'
import { ListPlus } from 'lucide-react'
import type { Agent, Workflow } from '@shared/schema'
import { local } from '@/lib/prefs'
import { toast } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { ContextMenuItem, ContextMenuSeparator } from '@/components/ui/menu'
import { Badge } from '@/components/ui/badge'
import { GroupHeader, ListGroup } from '@/components/layout/ListPane'
import { t } from '@shared/i18n'

/**
 * 「已收起」的角色 / 工作流（shared/builtin/folded.ts）在界面上的几样东西，角色页、工作流页共用：
 * 列表最下面的一组、右键菜单里的「放回列表」、详情头上的标记和按钮。
 */

const hint = () => t('收起的不在各处的选择列表里显示；工作流、技能和派活用到它时照常能用')

/** 列表最下面的「已收起」一组：默认不展开，展开过就记住；搜索、按标签筛选时一律展开，不然等于没搜到 */
export function FoldedGroup({
  id,
  count,
  filtering,
  compact,
  children,
}: {
  /** 哪个页面的（记展开状态用） */
  id: string
  count: number
  filtering: boolean
  compact?: boolean
  children: ReactNode
}) {
  const key = `folded-open:${id}`
  const [open, setOpen] = useState(() => local.get(key) === '1')
  if (!count) return null
  const collapsed = !filtering && !open
  return (
    <ListGroup
      groupId="#folded"
      label={t('已收起')}
      collapsed={collapsed}
      header={
        <div title={hint()}>
          <GroupHeader
            compact={compact}
            label={t('已收起')}
            count={count}
            collapsed={collapsed}
            onToggle={
              filtering
                ? undefined
                : () => {
                    local.set(key, open ? '0' : '1')
                    setOpen(!open)
                  }
            }
          />
        </div>
      }
    >
      {children}
    </ListGroup>
  )
}

/** 放回列表：存好后交给 onSaved 换掉页面上的那一份。写 false 不是去掉这个字段：服务端按「旧的 + 传来的」合并 */
export function unfoldItem<T extends Agent | Workflow>(
  { id, createdAt: _c, updatedAt: _u, ...rest }: T,
  save: (id: string, input: Omit<T, 'id' | 'createdAt' | 'updatedAt'>) => Promise<T>,
  onSaved: (saved: T) => void,
) {
  void save(id, { ...rest, folded: false })
    .then(onSaved)
    .catch((e) => toast.error((e as Error).message))
}

/** 右键菜单里的「放回列表」 */
export const UnfoldMenuItem = ({ onUnfold }: { onUnfold: () => void }) => (
  <>
    <ContextMenuItem onSelect={onUnfold}>
      <ListPlus className="h-4 w-4" />
      {t('放回列表')}
    </ContextMenuItem>
    <ContextMenuSeparator />
  </>
)

/** 详情头上的「已收起」标记 */
export const FoldedBadge = () => <Badge title={hint()}>{t('已收起')}</Badge>

/** 详情头上的「放回列表」按钮 */
export const UnfoldButton = ({ onUnfold, size }: { onUnfold: () => void; size?: 'sm' }) => (
  <Button variant="secondary" size={size} onClick={onUnfold} title={hint()}>
    <ListPlus className="h-4 w-4" />
    {t('放回列表')}
  </Button>
)

/** 选择列表最下面的一句：还有几个收起的没列出来，去哪找 */
export const FoldedNote = ({ hidden, search }: { hidden: number; search?: boolean }) =>
  hidden > 0 ? (
    <p className="px-2.5 pt-2 pb-1 text-caption leading-relaxed text-subtle">
      {search
        ? t('还有 {n} 个收起的，搜名字能找到', { n: hidden })
        : t('还有 {n} 个收起的，在工作流页放回列表后这里能选', { n: hidden })}
    </p>
  ) : null
