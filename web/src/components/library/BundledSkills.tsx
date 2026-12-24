import { useMemo, useState } from 'react'
import { BrushCleaning, Package, TriangleAlert } from 'lucide-react'
import { getCli } from '@shared/clis'
import { BUNDLED_CATEGORIES, type BundledSkill } from '@shared/library'
import { t } from '@shared/i18n'
import { Button } from '@/components/ui/button'
import { GroupHeader, ListEmpty, ListGroup, ListItem } from '@/components/layout/ListPane'
import { cliColor } from '@/lib/cli-style'
import { AgentDirCleanupDialog, useAgentDirScan } from '@/components/library/agent-install/AgentDirCleanup'

/** 分类的显示名：没在 BUNDLED_CATEGORIES 里的分类直接用目录名 */
export const categoryLabel = (id: string) => BUNDLED_CATEGORIES.find((c) => c.id === id)?.label ?? id

/**
 * 面板自带的 Skill 列表（左栏）：按分类分组，点一项右边看详情。
 * 这些技能随面板发布、放在安装目录里原地读（只读，随版本更新），所有 Agent 共用（ADR 0083、用户 2026-12-16）；
 * 行尾的颜色点是另外装到了哪些 Agent 自己的目录，「仅面板」标出离开面板用不了的
 */
/** 离不开面板的工具，挂出去也带不过去 */
const panelOnly = (i: BundledSkill) => i.portability?.level === 'needs-tools' && !i.portability.mountable

export function BundledSkills({
  query,
  picked,
  onPick,
  items,
  error,
}: {
  query: string
  /** 当前选中的技能名（地址里的 id） */
  picked?: string
  onPick: (name: string) => void
  /** 列表由页面统一拿（详情页也要用同一份），这里只负责画 */
  items: BundledSkill[] | null
  error: string
}) {
  const groups = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = (items ?? []).filter((i) => !q || `${i.name} ${i.description}`.toLowerCase().includes(q))
    const cats = [...BUNDLED_CATEGORIES, ...[...new Set(list.map((i) => i.category))].map((id) => ({ id, label: id }))]
    return cats
      .filter((c, i) => cats.findIndex((x) => x.id === c.id) === i)
      .map((c) => ({ ...c, items: list.filter((i) => i.category === c.id) }))
      .filter((g) => g.items.length)
  }, [items, query])

  if (error) return <p className="px-2 py-6 text-body text-warning">{t('读取失败：{error}', { error })}</p>
  if (!items) return <p className="px-2 py-6 text-body text-subtle">{t('读取中…')}</p>
  if (!groups.length)
    return <ListEmpty>{query ? t('没有符合的{kind}。', { kind: 'Skill' }) : t('还没有自带 Skill。')}</ListEmpty>
  return (
    <>
      {groups.map((g) => (
        <ListGroup key={g.id} header={<GroupHeader label={g.label} count={g.items.length} />}>
          {g.items.map((i) => (
            <ListItem
              key={i.name}
              compact
              selected={picked === i.name}
              onClick={() => onPick(i.name)}
              leading={<Package className="h-4 w-4 shrink-0 text-accent-text" />}
              title={i.name}
              subtitle={i.description || t('没有说明')}
              monoSubtitle={false}
              // 装到了哪些 Agent（颜色点）；只能在面板用的再标一下，免得以为在外面也能用
              trailing={
                i.agents?.length || panelOnly(i) ? (
                  <span
                    className="flex shrink-0 items-center gap-1"
                    title={
                      i.agents?.length
                        ? t('装到了 {cli}', { cli: i.agents.map((a) => getCli(a)?.name ?? a).join(t('、')) })
                        : undefined
                    }
                  >
                    {panelOnly(i) && <span className="mr-0.5 text-caption text-subtle">{t('仅面板')}</span>}
                    {i.agents?.map((a) => (
                      <span key={a} className="h-1.5 w-1.5 rounded-full" style={{ background: cliColor(a) }} />
                    ))}
                  </span>
                ) : undefined
              }
            />
          ))}
        </ListGroup>
      ))}
    </>
  )
}

/**
 * 左栏底部：技能放在哪、自动更新；「整理 Agent 目录」把以前面板放进 Agent 目录的副本收回来（ADR 0100）。
 * 扫到还有没整理的就在上面挂一条警告，整理完就消失
 */
export function BundledFooter({ onChanged }: { onChanged: () => void }) {
  const scan = useAgentDirScan()
  const [open, setOpen] = useState(false)
  const left = scan.findings.filter((f) => f.group === 'clean').length
  return (
    <div className="flex flex-col gap-2">
      {left > 0 && (
        <p className="flex items-start gap-1.5 rounded-lg bg-warning/10 px-2.5 py-1.5 text-caption leading-relaxed text-muted">
          <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
          {t('Agent 自己的目录里还有 {n} 个面板以前放的技能，在终端里用 CLI 时会读到。', { n: left })}
        </p>
      )}
      <p className="text-caption leading-relaxed text-subtle">
        {t('随面板发布，放在面板的安装目录里；面板按情境交给 Agent，不复制到别处，也不写进 Agent 自己的目录。')}
      </p>
      <Button size="sm" variant={left ? 'primary' : 'secondary'} onClick={() => setOpen(true)}>
        <BrushCleaning className="h-3.5 w-3.5" />
        {t('整理 Agent 目录')}
      </Button>
      {open && (
        <AgentDirCleanupDialog
          findings={scan.findings}
          onClose={() => setOpen(false)}
          onDone={() => {
            void scan.reload()
            onChanged()
          }}
        />
      )}
    </div>
  )
}
