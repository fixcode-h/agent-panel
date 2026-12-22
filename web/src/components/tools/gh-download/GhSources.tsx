import { Copy, ExternalLink, Settings2 } from 'lucide-react'
import { t } from '@shared/i18n'
import { AUTO_SOURCE, type DownloadSourceRow } from '@shared/tools/gh-download'
import { copyText } from '@/lib/copy-text'
import { useNav } from '@/lib/data'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { PaneSection } from '../frame/ToolFrame'

/** 右栏：从哪个来源下（自动或点名一个），贴了地址时每个来源写着换好的地址；下面是认得哪些地址 */
export function GhSources({
  rows,
  pick,
  onPick,
  url,
}: {
  rows: DownloadSourceRow[]
  pick: string
  onPick: (key: string) => void
  /** 整理后的下载地址，没贴是空 */
  url: string
}) {
  const { openSettings } = useNav()
  const auto = pick === AUTO_SOURCE
  // 自动时每个来源前面写第几个试：关着的、不适用的不参加
  let n = 0
  return (
    <>
      <PaneSection
        title={t('下载来源')}
        actions={
          <Button
            variant="link"
            className="text-footnote"
            onClick={() => openSettings('network')}
            title={t('在「设置 · 网络与代理 · GitHub 下载来源」里加镜像前缀、调顺序、开关来源')}
          >
            <Settings2 className="h-3.5 w-3.5" />
            {t('管理来源')}
          </Button>
        }
        data-gh-sources=""
      >
        <div role="radiogroup" aria-label={t('下载来源')} className="-mx-2 flex flex-col gap-0.5">
          <SourceRow
            on={auto}
            label={t('自动')}
            detail={t('按下面的顺序试，卡住就换下一个')}
            onClick={() => onPick(AUTO_SOURCE)}
          />
          {rows.map((r) => {
            const usable = !url || !!r.url
            const joins = r.enabled && usable
            return (
              <SourceRow
                key={r.key}
                on={pick === r.key}
                order={auto && joins ? ++n : undefined}
                label={r.label}
                off={!r.enabled}
                disabled={!usable}
                detail={
                  r.url ?? (url ? t('下不了这个地址') : r.fileOnly ? t('只能下仓库里的单个文件') : t('什么地址都能下'))
                }
                mono={!!r.url}
                url={r.url}
                onClick={() => onPick(r.key)}
              />
            )
          })}
        </div>
      </PaneSection>
      <PaneSection title={t('能贴哪些地址')}>
        <dl className="flex flex-col gap-2.5">
          {KINDS().map(([name, sample]) => (
            <div key={name} className="flex min-w-0 flex-col gap-0.5">
              <dt className="text-footnote text-muted">{name}</dt>
              <dd className="truncate font-mono text-caption text-subtle" title={sample}>
                {sample}
              </dd>
            </div>
          ))}
        </dl>
      </PaneSection>
    </>
  )
}

const KINDS = () => [
  [t('Release 附件'), 'github.com/owner/repo/releases/download/v1.0/app.zip'],
  [t('仓库里的一个文件'), 'github.com/owner/repo/blob/main/README.md'],
  [t('整个仓库或某个分支，下到的是源码 zip'), 'github.com/owner/repo/tree/dev'],
]

function SourceRow({
  on,
  order,
  label,
  detail,
  mono,
  off,
  disabled,
  url,
  onClick,
}: {
  on: boolean
  /** 自动时第几个试 */
  order?: number
  label: string
  detail: string
  mono?: boolean
  /** 设置里关着：自动时跳过，点名还能用 */
  off?: boolean
  disabled?: boolean
  url?: string
  onClick: () => void
}) {
  return (
    <div
      className={cn('group flex items-center gap-1 rounded-lg pr-1.5', on ? 'bg-sel' : !disabled && 'hover:bg-hover')}
    >
      <button
        type="button"
        role="radio"
        aria-checked={on}
        disabled={disabled}
        onClick={onClick}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 px-2 py-2 text-left disabled:cursor-default disabled:opacity-50"
      >
        <span
          className={cn(
            'grid h-5 w-5 shrink-0 place-items-center rounded-full text-micro font-semibold tabular-nums',
            on ? 'bg-accent text-on-accent' : order ? 'bg-accent-soft text-accent-text' : 'border border-line-strong',
          )}
        >
          {on ? <span className="h-2 w-2 rounded-full bg-current" /> : order}
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate text-body font-medium">{label}</span>
            {off && <span className="shrink-0 text-caption text-subtle">{t('设置里关着')}</span>}
          </span>
          <span className={cn('truncate text-caption text-subtle', mono && 'font-mono')} title={detail}>
            {detail}
          </span>
        </span>
      </button>
      {url && (
        // 平时不占位，地址能多显示几个字；悬停、键盘走到这一行、触屏上才出现
        <span className="hidden shrink-0 group-focus-within:flex group-hover:flex [@media(hover:none)]:flex">
          <IconButton
            icon={Copy}
            label={t('复制这个地址')}
            onClick={() => void copyText(url, { done: t('已复制'), fail: t('复制失败') })}
          />
          <IconButton
            icon={ExternalLink}
            label={t('交给浏览器下载')}
            onClick={() => window.open(url, '_blank', 'noopener')}
          />
        </span>
      )}
    </div>
  )
}
