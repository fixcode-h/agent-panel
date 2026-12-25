import { useEffect, useRef, useState } from 'react'
import { ShieldCheck } from 'lucide-react'
import { ruleText } from '@shared/allow-rules'
import { grantSummary } from '@shared/grants/notes'
import { grantSource } from '@shared/grants/sources'
import { t } from '@shared/i18n'
import type { GrantRule, Task, TaskMessage } from '@shared/schema'
import { ComposerPopover } from '@/components/ui/composer-popover'
import { RevokeButton } from '@/components/ui/grant-badge'
import { fmtClock } from '@/lib/tasks'
import { useEscape } from '@/lib/useEscape'
import { cn } from '@/lib/utils'

/** 浮层里先列最近几条自动允许，其余的点「显示更多」每次再加这么多 */
const PAGE = 8
const MORE = 50

const autoNotes = (task: Pick<Task, 'messages'>) =>
  task.messages.filter((m) => m.role === 'system' && m.grant && m.grant.via !== 'user')

/** 这条规则给人看的说法：拒绝的写是哪一个询问，放行的取对话里点「本对话不再询问」那一行记的，没有就按键名写 */
function ruleName(task: Pick<Task, 'messages'>, { rule, label }: Pick<GrantRule, 'rule' | 'label'>) {
  if (label) return label
  const from = task.messages.find((m) => m.grant?.rule === rule && m.grant.label)
  return from?.grant?.label || ruleText(rule)
}

/** 记着规则（允许的、拒绝的都算）、或者面板替你放行过时才显示 */
export const hasGrants = (task: Pick<Task, 'messages' | 'grants'>) => grantSummary(task).any

/**
 * 输入框上方状态行里的「放行规则」（用户 2026-11-26 选的方案 A 的总入口）：这个对话记下了哪些放行规则、拒绝过哪些不再问、
 * 各自自动处理了几次，允许和拒绝在一处看、逐条撤销；下面是面板替你放行的那些。自动允许的在对话里不标（用户 2026-12-25），
 * 没挂上工具卡片的只有这里看得到，所以要能一直翻到第一条
 */
export function GrantRulesButton({ task }: { task: Task }) {
  const [open, setOpen] = useState(false)
  const [shown, setShown] = useState(PAGE)
  const ref = useRef<HTMLDivElement>(null)
  useEscape(open, () => setOpen(false))
  // 点外面关：和待办、计划窗口一样
  useEffect(() => {
    if (!open) return
    const down = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', down)
    return () => document.removeEventListener('mousedown', down)
  }, [open])
  const sum = grantSummary(task)
  if (!sum.any) return null
  // 记成拒绝的（推送授权拒绝过）、从父对话带来的也列出来，各自标明；撤掉后下次需要时重新问
  const kept = task.grants?.rules ?? []
  const rules = kept.map((g) => g.rule)
  const auto = autoNotes(task)
  const notes = sum.autoAllowed
  const count = (rule: string) => auto.filter((m) => m.grant?.rule === rule).length
  const others = notes.filter((m) => !m.grant?.rule || !rules.includes(m.grant.rule))
  return (
    // 不设 relative：弹层以输入框上方整条状态条为基准往上弹（status-dock），左边和输入框对齐，也不被状态条的裁切挡住
    <div ref={ref} className="flex min-w-0 shrink items-center">
      <button
        type="button"
        aria-expanded={open}
        aria-label={t('放行规则')}
        onClick={() => {
          setShown(PAGE)
          setOpen((v) => !v)
        }}
        className={cn(
          'flex min-w-0 cursor-pointer items-center gap-1.5 rounded-lg px-1.5 py-1 text-body text-muted transition-colors hover:bg-sel hover:text-fg',
          open && 'bg-sel text-fg',
        )}
      >
        <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-success" />
        {/* 只有拒绝、没有允许的规则时不写「0 条」：读着像什么都没记住 */}
        <span className="shrink-0 font-medium">
          {sum.allowed > 0 ? t('放行规则 {n} 条', { n: sum.allowed }) : t('放行规则')}
        </span>
        {sum.denied > 0 && (
          <span className="shrink-0 text-xs text-subtle">{t('· 拒绝 {n} 条', { n: sum.denied })}</span>
        )}
        {notes.length > 0 && (
          <span className="shrink-0 text-xs text-subtle">{t('· 自动允许 {n} 次', { n: notes.length })}</span>
        )}
      </button>
      {open && (
        <ComposerPopover
          role="dialog"
          aria-label={t('放行规则')}
          width="min(520px, calc(100vw - 2rem))"
          className="max-h-[min(64vh,560px)]"
        >
          <div className="flex shrink-0 items-center gap-2 border-b px-4 pt-3.5 pb-3">
            <ShieldCheck className="h-4 w-4 shrink-0 text-success" />
            <span className="text-body font-medium">{t('这个对话的放行规则')}</span>
            <span className="ml-auto text-caption text-subtle">{t('撤销后会重新问你')}</span>
          </div>
          <div className="flex min-h-0 flex-col overflow-y-auto py-2">
            {rules.length === 0 && (
              <span className="px-4 py-1 text-caption text-subtle">
                {t('还没有记下规则：授权卡上点「本对话不再询问」才会记')}
              </span>
            )}
            {kept.map(({ rule: r, from, denied, label }) => (
              <div key={r} data-grant-rule={r} className="flex min-h-8 min-w-0 items-center gap-2 px-4">
                <span className="min-w-0 flex-1 truncate text-footnote text-fg" title={label || r}>
                  {ruleName(task, { rule: r, label })}
                </span>
                {denied && (
                  <span className="shrink-0 text-caption text-subtle" data-grant-denied="">
                    {t('拒绝过，不再问')}
                  </span>
                )}
                {from === 'parent' && (
                  <span className="shrink-0 text-caption text-subtle" data-grant-from="parent">
                    {t('父对话带来的')}
                  </span>
                )}
                {(!denied || count(r) > 0) && (
                  <span className="shrink-0 text-caption text-subtle tabular-nums">{t('{n} 次', { n: count(r) })}</span>
                )}
                <RevokeButton task={task} rule={r} label={denied ? t('重新问我') : t('撤销')} />
              </div>
            ))}
            {notes.length > 0 && (
              <>
                <div className="mx-4 my-1.5 border-t border-line" />
                <span className="px-4 pb-1 text-caption text-subtle">{t('最近自动允许的')}</span>
                {notes
                  .slice(-shown)
                  .reverse()
                  .map((m) => (
                    <RecentRow key={m.id} m={m} />
                  ))}
                {notes.length > shown && (
                  <button
                    type="button"
                    onClick={() => setShown((n) => n + MORE)}
                    className="mx-2 flex h-7 shrink-0 cursor-pointer items-center rounded-sm px-2 text-left text-footnote text-accent-text hover:bg-sel"
                  >
                    {t('显示更多（还有 {n} 项）', { n: notes.length - shown })}
                  </button>
                )}
              </>
            )}
            {others.length > 0 && (
              <span className="px-4 pt-1.5 text-caption text-subtle">
                {t('只读命令、测试步骤这类是面板默认放行的，不用记规则')}
              </span>
            )}
          </div>
        </ComposerPopover>
      )}
    </div>
  )
}

function RecentRow({ m }: { m: TaskMessage }) {
  const g = m.grant!
  return (
    <div className="flex min-h-6 min-w-0 items-center gap-2 px-4 text-caption" title={g.title || m.text}>
      <span className="w-16 shrink-0 text-subtle tabular-nums">{fmtClock(m.at)}</span>
      <span className="min-w-0 flex-1 truncate font-mono text-muted">{g.title || m.text}</span>
      <span className="shrink-0 text-subtle">{grantSource(g).badge()}</span>
    </div>
  )
}
