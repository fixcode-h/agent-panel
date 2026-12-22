import { ChevronRight, Folder } from 'lucide-react'
import { t } from '@shared/i18n'
import { formatBytes } from '@shared/memory'
import type { PanFile } from '@shared/tools/baidu-pan/schema'
import { coveredBy, isPicked, togglePick } from '@shared/tools/baidu-pan/select'
import { fileIcon } from '@/lib/file-icon'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'

export interface PanCrumb {
  name: string
  /** 空 = 第一层 */
  path: string
}

/** 分享或网盘里的一层：勾选、点文件夹名进去、面包屑回上一层。勾了文件夹，里面的就跟着选上不能单独去掉 */
export function PanFileList({
  crumbs,
  items,
  more,
  loading,
  picked,
  onPicked,
  onOpen,
  onMore,
}: {
  crumbs: PanCrumb[]
  items: PanFile[]
  more: boolean
  loading: boolean
  picked: PanFile[]
  onPicked: (v: PanFile[]) => void
  onOpen: (crumbs: PanCrumb[]) => void
  onMore: () => void
}) {
  const free = items.filter((f) => !coveredBy(picked, f))
  const all = items.length > 0 && items.every((f) => isPicked(picked, f))
  const toggleAll = () => onPicked(free.reduce((sel, f) => togglePick(sel, f, !all), picked))
  return (
    <div className="flex min-w-0 flex-col rounded-lg border" data-pan-files>
      <div className="flex min-w-0 items-center gap-3 border-b px-3 py-2">
        <Checkbox
          checked={all}
          disabled={!free.length}
          onChange={toggleAll}
          ariaLabel={t('全选这一层')}
          title={t('全选这一层')}
        />
        <nav className="flex min-w-0 flex-1 flex-wrap items-center gap-1 text-caption" aria-label={t('所在位置')}>
          {crumbs.map((c, i) => (
            <span key={c.path || '/'} className="flex min-w-0 items-center gap-1">
              {i > 0 && <ChevronRight className="h-3 w-3 shrink-0 text-subtle" />}
              {i < crumbs.length - 1 ? (
                <Button variant="link" className="truncate" onClick={() => onOpen(crumbs.slice(0, i + 1))}>
                  {c.name}
                </Button>
              ) : (
                <span className="truncate text-muted">{c.name}</span>
              )}
            </span>
          ))}
        </nav>
        <span className="shrink-0 text-caption text-subtle tabular-nums">{t('{n} 项', { n: items.length })}</span>
      </div>
      <ul className="flex max-h-[360px] min-h-[96px] flex-col overflow-y-auto p-1" aria-busy={loading}>
        {items.map((f) => {
          const Icon = f.isDir ? Folder : fileIcon(f.name)
          const over = coveredBy(picked, f)
          return (
            <li
              key={f.fsid || f.path}
              className="flex min-w-0 items-center gap-3 rounded-md px-2 py-1.5 hover:bg-sel/40"
              data-pan-file={f.name}
            >
              <Checkbox
                checked={isPicked(picked, f)}
                disabled={!!over}
                onChange={(on) => onPicked(togglePick(picked, f, on))}
                ariaLabel={t('选 {name}', { name: f.name })}
                title={over ? t('已经随「{name}」一起选上', { name: over.name }) : undefined}
              />
              <Icon className="h-4 w-4 shrink-0 text-subtle" />
              {f.isDir ? (
                <button
                  type="button"
                  className="min-w-0 flex-1 cursor-pointer truncate text-left text-body hover:underline"
                  title={t('打开 {name}', { name: f.name })}
                  onClick={() => onOpen([...crumbs, { name: f.name, path: f.path }])}
                >
                  {f.name}
                </button>
              ) : (
                <span className="min-w-0 flex-1 truncate text-body" title={f.name}>
                  {f.name}
                </span>
              )}
              <span className="shrink-0 text-caption text-muted tabular-nums">
                {f.isDir ? t('文件夹') : formatBytes(f.size)}
              </span>
            </li>
          )
        })}
        {!items.length && (
          <li className="px-3 py-6 text-center text-body text-subtle">{loading ? t('读取中…') : t('这里是空的')}</li>
        )}
        {more && (
          <li className="px-2 py-1.5">
            <Button variant="ghost" size="sm" disabled={loading} onClick={onMore}>
              {t('再显示 100 项')}
            </Button>
          </li>
        )}
      </ul>
    </div>
  )
}
