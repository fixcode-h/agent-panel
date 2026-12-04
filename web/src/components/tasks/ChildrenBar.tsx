import { Fragment, useEffect, useRef, useState } from 'react'
import { ChevronRight, CircleAlert, GitFork, Hand, Loader2, RotateCw, X } from 'lucide-react'
import { t } from '@shared/i18n'
import { childCounts, sortChildren } from '@shared/task'
import { cn } from '@/lib/utils'
import { ChildReportButton } from './ChildReport'
import { useEscape } from '@/lib/useEscape'
import { UnreadDot } from '@/components/ui/badge'
import { IconButton } from '@/components/ui/icon-button'
import { Button } from '@/components/ui/button'
import { ComposerPopover } from '@/components/ui/composer-popover'
import { NumberRoll } from '@/components/ui/motion'
import { ChildRowContent, childGroups } from './ChildSwitcher'
import { ChildLetters } from './ChildMail'
import { usePeerMail } from './child-open'
import { childDirty, listedChildren, stageConfirm, type ChildSummary } from './child-line'
import { ChildConfirmButton } from './ChildConfirm'
import { DesignConfirmButton } from './DesignConfirm'

/**
 * 子对话入口：输入框上方状态条（status-dock）里的一项「子对话 3/6」，点开是悬浮窗列表。
 * 等你回答的那几个由状态条最左边的「N 件等你」负责（status-dock/WaitingChip），这里不再重复；
 * 以前每个在跑的子对话还各画一块小卡片，和运行区那几行是同一份信息，一行塞不下（用户 2026-12-04 选方案 A）。
 * 默认只列进程还活着的子对话（预热、等下一句、正在执行），切到「全部」能看到已关闭的。
 * 排序：正在执行的在上，其余按最近一条消息的时间倒序。
 */
export function ChildrenBar({
  kids,
  openChild,
  onOpen,
  onClose,
  onResume,
}: {
  kids: ChildSummary[]
  openChild: string
  onOpen: (id: string) => void
  onClose: () => void
  /** 停下的子对话一键继续：重新占执行位，从停下的地方接着做 */
  onResume: (id: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [all, setAll] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  // 每个子对话和父对话之间的信、还没被父对话读到的汇报（ADR 0034）：面板按子对话分组，展开才列往来
  const mail = usePeerMail()
  const unreadOf = (id: string) => mail?.unread.get(id) ?? 0
  const unread = kids.reduce((n, c) => n + unreadOf(c.id), 0)
  // 展开了哪几个子对话的往来：没手动点过的，有未读汇报的默认展开
  const [fold, setFold] = useState<Record<string, boolean>>({})
  const expanded = (id: string) => fold[id] ?? unreadOf(id) > 0
  useEscape(open, () => setOpen(false))
  // 点外面关：和项目里其他浮层一样
  useEffect(() => {
    if (!open) return
    const down = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', down)
    return () => document.removeEventListener('mousedown', down)
  }, [open])

  // 分子（还在进行）和分母（进程还活着的）同一份数据算出来，不再各处各算一遍
  const { running: working, total } = childCounts(kids)
  // 「运行中」列转圈的那些：计划没做完、后台命令还没回、已解决但还在跑的子对话也算（见 listedChildren）
  const shown = all ? sortChildren(kids) : listedChildren(kids)
  const current = kids.find((c) => c.id === openChild)

  // CLI 还活着的子对话数：「子对话」入口流光、悬浮说明用
  const cliKids = kids.filter((c) => c.cliAlive).length

  return (
    // 不设 relative：弹层以整条状态条为基准往上弹（和输入框左对齐），不跟着这一项的位置走
    <div ref={ref} className="flex min-w-0 shrink-0 items-center gap-1">
      {kids.length > 0 && (
        <>
          <button
            type="button"
            aria-expanded={open}
            aria-label={
              working > 0
                ? t('子对话，{n} 个进行中，共 {total} 个', { n: working, total })
                : t('子对话 {n}', { n: total })
            }
            onClick={() => setOpen((v) => !v)}
            title={cliKids ? t('Agent 存活：{n} 个子对话', { n: cliKids }) : undefined}
            className="flex min-w-0 shrink-0 cursor-pointer items-center gap-2 rounded-lg px-1.5 py-1 text-body text-muted transition-colors hover:bg-sel hover:text-fg"
          >
            <GitFork className="h-3.5 w-3.5 shrink-0 text-subtle" />
            {/* 有子对话的 CLI 还活着：「子对话」三个字流光，和标题、侧栏一致 */}
            <span
              className={cn('shrink-0 font-medium @max-3xl/dock:hidden', cliKids > 0 && 'cli-alive-title')}
              style={cliKids > 0 ? ({ '--cli-base': 'var(--muted)' } as React.CSSProperties) : undefined}
            >
              {t('子对话')}
            </span>
            {/* 进行中的在前、总数在后：转圈 3/5 读作「3 个还在进行，一共 5 个」，总数不重复说两遍 */}
            {working > 0 ? (
              <span className="flex shrink-0 items-center gap-1 pr-1 text-xs text-accent-text tabular-nums">
                <Loader2 className="h-3 w-3 animate-spin" />
                <NumberRoll value={`${working}/${total}`} />
              </span>
            ) : (
              // 没在跑时只写总数，不出现 0/2
              <NumberRoll value={total} className="shrink-0 text-xs text-subtle tabular-nums" />
            )}
            {/* 子对话交回、父对话还没读到的汇报：面板里展开那个子对话就能看到是哪一封 */}
            {unread > 0 && (
              <span data-child-unread className="flex shrink-0 items-center gap-1 pr-1 text-xs text-accent-text">
                <UnreadDot />
                {t('{n} 封未读', { n: unread })}
              </span>
            )}
          </button>
          {current && <IconButton icon={X} label={t('关闭子对话')} onClick={onClose} />}
        </>
      )}
      {open && (
        <ComposerPopover width="min(480px, calc(100% - 1.5rem))">
          <div className="flex items-center gap-2 border-b px-3 py-2">
            <span className="text-body font-medium">{t('子对话')}</span>
            <span data-child-summary className="min-w-0 truncate text-xs text-subtle">
              {unread > 0 ? t('{n} 个 · {m} 封未读', { n: kids.length, m: unread }) : t('{n} 个', { n: kids.length })}
            </span>
            {/* 样子和 Segmented 一样，但界面检查按「按钮 + aria-pressed」找「全部」，这里不换成单选组 */}
            <div className="seg-track ml-auto flex shrink-0 rounded-md p-0.5">
              {(
                [
                  [false, t('运行中')],
                  [true, t('全部')],
                ] as const
              ).map(([v, label]) => (
                <button
                  key={String(v)}
                  type="button"
                  aria-pressed={all === v}
                  onClick={() => setAll(v)}
                  className={cn(
                    'cursor-pointer rounded-sm px-2 py-0.5 text-xs',
                    all === v ? 'seg-thumb font-medium' : 'text-muted hover:text-fg',
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="max-h-[min(46vh,320px)] overflow-y-auto p-1">
            {childGroups(shown, all).map((g) => (
              <Fragment key={g.key}>
                {g.label && (
                  <p className="px-2.5 pt-2 pb-1 text-caption font-medium text-subtle">
                    {g.label} · {g.items.length}
                  </p>
                )}
                {g.items.map((c) => {
                  // 停下时独立分支里还有没提交的改动：在卡片上直接说出来，并给「继续」
                  const dirty = childDirty(c)
                  const letters = mail?.letters.get(c.id) ?? []
                  const n = unreadOf(c.id)
                  const exp = expanded(c.id)
                  return (
                    <Fragment key={c.id}>
                      <div className="group/kid relative flex min-w-0 items-start">
                        <button
                          type="button"
                          data-child-item
                          onClick={() => {
                            // 点条目只切换右边要看的子对话，浮层不关；点浮层外面或按 Escape 才关
                            onOpen(c.id)
                          }}
                          className={cn(
                            'flex w-full min-w-0 cursor-pointer items-start gap-2 rounded-lg py-2 pr-9 pl-2.5 text-left transition-colors hover:bg-sel',
                            c.id === openChild && 'bg-sel',
                          )}
                        >
                          {/* 图标、状态标签、说明、分支和标题旁的下拉读同一份，两处不再各画一套 */}
                          <ChildRowContent c={c} viewing={c.id === openChild} pending={n} />
                        </button>
                        {/* 展开看它和父对话之间的信：只有信（交代、汇报、提问……），状态已经在上面这一行 */}
                        <button
                          type="button"
                          data-child-expand
                          aria-expanded={exp}
                          aria-label={t('「{title}」的往来', { title: c.title })}
                          title={t('看它和父对话之间的信')}
                          onClick={() => setFold((f) => ({ ...f, [c.id]: !exp }))}
                          className="absolute top-1.5 right-1.5 flex h-6 cursor-pointer items-center gap-0.5 rounded-md px-1 text-caption text-subtle tabular-nums hover:bg-sel hover:text-fg"
                        >
                          {letters.length > 0 && letters.length}
                          <ChevronRight className={cn('h-3.5 w-3.5 transition-transform', exp && 'rotate-90')} />
                        </button>
                      </div>
                      {exp && <ChildLetters letters={letters} />}
                      {c.design && (
                        // 方案子对话交了方案 / 文档定稿（ADR 0095）：直接给「查看方案」
                        <div className="flex min-w-0 items-center gap-1.5 pr-1 pb-1 pl-9">
                          <span className="min-w-0 truncate text-caption text-warning">{t('方案等你确认')}</span>
                          <DesignConfirmButton childId={c.id} className="ml-auto h-6 shrink-0 px-2 text-xs" />
                        </div>
                      )}
                      {c.diagnosis && !c.design && (
                        // 在等你确认诊断报告：这里直接给「查看报告」，不用先进子对话找交报告那一行
                        <div className="flex min-w-0 items-center gap-1.5 pr-1 pb-1 pl-9">
                          <span className="min-w-0 truncate text-caption text-warning">{t('诊断报告等你确认')}</span>
                          <ChildReportButton childId={c.id} className="ml-auto h-6 shrink-0 px-2 text-xs" />
                        </div>
                      )}
                      {c.waiting?.kind === 'action' && (
                        // 在等你操作（request_user_action）：不在父对话里另出卡片，给「去操作」在右栏打开它，
                        // 步骤和交回都在子对话自己的输入框上面（用户 2026-11-05 在设计稿上批注定的）
                        <div className="flex min-w-0 items-center gap-1.5 pr-1 pb-1 pl-9">
                          <Button size="sm" className="ml-auto h-6 shrink-0 px-2 text-xs" onClick={() => onOpen(c.id)}>
                            <Hand className="h-3 w-3" />
                            {t('去操作')}
                          </Button>
                        </div>
                      )}
                      {stageConfirm(c) && (
                        // 工作流节点做完、等你确认这一步的结果：和诊断报告一样直接给「查看结果」
                        <div className="flex min-w-0 items-center gap-1.5 pr-1 pb-1 pl-9">
                          {/* 等的是哪一步上面一行已经写了（childNote），这里只说要你做什么，不重复整句 */}
                          <span className="min-w-0 truncate text-caption text-warning">{t('阶段结果等你确认')}</span>
                          <ChildConfirmButton childId={c.id} className="ml-auto h-6 shrink-0 px-2 text-xs" />
                        </div>
                      )}
                      {dirty && (
                        // 没提交的改动还在分支目录里：写清几个文件、哪个目录，并给一键继续
                        <div className="flex min-w-0 items-center gap-1.5 pr-1 pb-1 pl-9">
                          <CircleAlert className="h-3 w-3 shrink-0 text-warning" />
                          <span className="shrink-0 text-caption text-warning" title={dirty.dir || undefined}>
                            {dirty.text}
                          </span>
                          {dirty.dir && (
                            <span className="min-w-0 truncate font-mono text-caption text-subtle">{dirty.dir}</span>
                          )}
                          <button
                            type="button"
                            onClick={() => onResume(c.id)}
                            title={t('让它接着做：重新占执行位，从停下的地方继续')}
                            className="ml-auto flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-caption text-accent-text hover:bg-sel"
                          >
                            <RotateCw className="h-3 w-3" />
                            {t('继续')}
                          </button>
                        </div>
                      )}
                    </Fragment>
                  )
                })}
              </Fragment>
            ))}
            {!shown.length && (
              <p className="px-2.5 py-3 text-xs text-subtle">{all ? t('还没有子对话') : t('没有正在运行的子对话')}</p>
            )}
          </div>
        </ComposerPopover>
      )}
    </div>
  )
}
