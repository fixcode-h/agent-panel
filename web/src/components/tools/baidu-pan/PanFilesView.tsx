import { useMemo, useState } from 'react'
import { ArrowDown, ArrowLeft, ArrowUp, ArrowUpDown, ChevronRight, LayoutGrid, List, RotateCw } from 'lucide-react'
import { t } from '@shared/i18n'
import { coveredBy, isPicked, togglePick } from '@shared/tools/baidu-pan/select'
import { PAN_SORTS, arrange, nextSort, recentShares } from '@shared/tools/baidu-pan/view'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { FileTypeIcon } from '@/components/ui/file-type-icon'
import { IconButton } from '@/components/ui/icon-button'
import { Menu, MenuContent, MenuRadioGroup, MenuRadioItem, MenuTrigger } from '@/components/ui/menu'
import { SearchBox } from '@/components/ui/search-box'
import { Segmented } from '@/components/ui/segmented'
import { PanEmpty } from './PanEmpty'
import { PanFileGrid, PanFileSkeleton, PanFileTable, type PanFileActions } from './PanFileViews'
import { PanPickBar } from './PanPickBar'
import type { PanLook } from './pan-look'
import { dayTime, sortLabel } from './pan-text'
import { usePanStart } from './use-pan-start'
import type { PanPage } from './use-baidu-pan'
import type { PanFiles } from './use-pan-files'

/** 文件区：路径和工具条、列表或图标、勾了以后从底下浮出来的操作条。「我的网盘」和「分享链接」是同一套 */
export function PanFilesView({
  page,
  files,
  connecting,
  look,
  onLook,
  dir,
  onDir,
  onTransfers,
}: {
  page: PanPage
  files: PanFiles
  /** 还在查登录状态：先显示骨架，不让人以为网盘是空的 */
  connecting: boolean
  look: PanLook
  onLook: (patch: Partial<PanLook>) => void
  dir: string
  onDir: (v: string) => void
  onTransfers: () => void
}) {
  const [query, setQuery] = useState('')
  const { list, crumbs, picked, setPicked } = files
  const items = list?.items
  const shown = useMemo(() => arrange(items ?? [], query, look.sort), [items, query, look.sort])
  const start = usePanStart({ page, files, dir, onTransfers })
  const share = files.from === 'share'
  const at = crumbs[crumbs.length - 1]!

  if (share && !list && !files.loading)
    return <ShareHome page={page} error={files.error} onOpen={(link, pwd) => void files.open(link, pwd)} />

  const enter = (next: typeof crumbs) => {
    setQuery('')
    void files.enter(next)
  }
  const free = shown.filter((f) => !coveredBy(picked, f))
  const all = shown.length > 0 && shown.every((f) => isPicked(picked, f))
  const actions: PanFileActions = {
    picked,
    busy: !!page.busy,
    onToggle: (f, on) => setPicked(togglePick(picked, f, on)),
    onOpen: (f) => enter([...crumbs, { name: f.name, path: f.path }]),
    onDownload: (f) => void start([f], 'now'),
  }
  const waiting = connecting || files.entering
  const Dir = look.sort.desc ? ArrowDown : ArrowUp
  return (
    <div className="@container flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 px-4 pt-3 pb-2">
        <div className="flex min-w-0 flex-1 basis-60 items-center gap-1.5">
          <IconButton
            icon={ArrowLeft}
            size="sm"
            label={t('返回上一层')}
            disabled={crumbs.length < 2}
            onClick={() => enter(crumbs.slice(0, -1))}
            className="disabled:opacity-30"
          />
          <nav className="flex min-w-0 flex-wrap items-center gap-1 text-body" aria-label={t('所在位置')}>
            {crumbs.map((c, i) => (
              <span key={c.path || '/'} className="flex min-w-0 items-center gap-1">
                {i > 0 && <ChevronRight className="h-3.5 w-3.5 shrink-0 text-subtle" />}
                {i < crumbs.length - 1 ? (
                  <Button
                    variant="link"
                    tone="muted"
                    className="max-w-48 truncate"
                    onClick={() => enter(crumbs.slice(0, i + 1))}
                  >
                    {c.name}
                  </Button>
                ) : (
                  <span className="max-w-72 truncate font-medium" title={c.name}>
                    {c.name}
                  </span>
                )}
              </span>
            ))}
          </nav>
          {!waiting && !!items && (
            <span className="shrink-0 pl-1 text-caption text-subtle tabular-nums">
              {t('{n} 项', { n: items.length })}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <div className="w-44 @4xl:w-60">
            <SearchBox key={at.path} live placeholder={t('在这一层里找')} onSearch={setQuery} />
          </div>
          <IconButton
            icon={RotateCw}
            size="sm"
            label={t('刷新')}
            disabled={!list || files.loading}
            onClick={() => void files.refresh()}
            className={cn(files.loading && '[&_svg]:animate-spin')}
          />
          <Menu>
            <MenuTrigger asChild>
              <IconButton icon={ArrowUpDown} size="sm" label={t('排序：{by}', { by: sortLabel(look.sort.key) })} />
            </MenuTrigger>
            <MenuContent>
              <MenuRadioGroup value={look.sort.key}>
                {PAN_SORTS.map((k) => (
                  <MenuRadioItem key={k} value={k} onSelect={() => onLook({ sort: nextSort(look.sort, k) })}>
                    <span className="flex-1">{sortLabel(k)}</span>
                    {look.sort.key === k && <Dir className="h-3.5 w-3.5 text-subtle" />}
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuContent>
          </Menu>
          <Segmented<PanLook['view']>
            label={t('显示方式')}
            size="sm"
            iconOnly
            value={look.view}
            onChange={(view) => onLook({ view })}
            options={[
              { id: 'list', label: t('列表'), icon: List },
              { id: 'grid', label: t('大图标'), icon: LayoutGrid },
            ]}
          />
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col md:overflow-y-auto" aria-busy={waiting} data-pan-files>
        {waiting ? (
          <PanFileSkeleton view={look.view} />
        ) : files.error ? (
          <PanEmpty
            failed
            title={t('没读出来')}
            action={
              <Button variant="secondary" size="sm" onClick={() => void files.open()}>
                <RotateCw className="h-3.5 w-3.5" />
                {t('再试一次')}
              </Button>
            }
          >
            {files.error}
          </PanEmpty>
        ) : !shown.length ? (
          query ? (
            <PanEmpty title={t('这一层没有「{q}」', { q: query })}>{t('只找当前这一层，不会进文件夹里找。')}</PanEmpty>
          ) : share || crumbs.length > 1 ? (
            <PanEmpty title={t('这个文件夹是空的')} />
          ) : (
            <DriveHint />
          )
        ) : look.view === 'grid' ? (
          <PanFileGrid items={shown} actions={actions} />
        ) : (
          <PanFileTable
            items={shown}
            actions={actions}
            all={all}
            canAll={free.length > 0}
            onAll={() => setPicked(free.reduce((sel, f) => togglePick(sel, f, !all), picked))}
            sort={look.sort}
            onSort={(k) => onLook({ sort: nextSort(look.sort, k) })}
          />
        )}
        {!waiting && !!list?.more && (
          <Button
            variant="ghost"
            size="sm"
            className="mx-auto my-3"
            disabled={files.loading}
            onClick={() => void files.more()}
          >
            {t('再显示 100 项')}
          </Button>
        )}
        {picked.length > 0 && (
          <PanPickBar
            page={page}
            picked={picked}
            share={share}
            dir={dir}
            onDir={onDir}
            onClear={() => setPicked([])}
            onStart={(how) => void start(picked, how)}
          />
        )}
      </div>
    </div>
  )
}

/** 自己网盘这一层是空的：说清楚为什么看不到别的文件，和怎么让它出现在这里 */
function DriveHint() {
  return (
    <PanEmpty
      title={t('「我的应用数据/bdpan」里还没有文件')}
      action={
        <Button
          variant="secondary"
          size="sm"
          onClick={() => window.open('https://pan.baidu.com/', '_blank', 'noopener')}
        >
          {t('打开百度网盘网页')}
        </Button>
      }
    >
      {t(
        '百度只开放这一个文件夹。想下网盘里别处的文件，先在百度网盘里移到或复制到它里面；别人分享的，把链接贴到上面就行。',
      )}
    </PanEmpty>
  )
}

/** 还没打开分享：下过的分享放在这里，点一下重新打开 */
function ShareHome({
  page,
  error,
  onOpen,
}: {
  page: PanPage
  error: string
  onOpen: (link: string, pwd: string) => void
}) {
  const recent = recentShares(page.data?.jobs ?? [])
  return (
    <div className="flex min-h-0 flex-1 flex-col md:overflow-y-auto" data-pan-share-home>
      {error ? (
        <PanEmpty failed compact={recent.length > 0} title={t('打不开这个分享')}>
          {error}
        </PanEmpty>
      ) : (
        <PanEmpty compact={recent.length > 0} title={t('把分享链接贴到上面')}>
          {t('带提取码的整段文字也认得，贴进来就能看里面有什么。只是看，不会马上转存。')}
        </PanEmpty>
      )}
      {recent.length > 0 && (
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-2 px-4 pb-6">
          <h3 className="px-1 text-caption text-subtle">{t('最近下过的分享')}</h3>
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-2">
            {recent.map((r) => (
              <li key={r.url}>
                <button
                  type="button"
                  onClick={() => onOpen(r.url, r.pwd)}
                  title={t('重新打开这个分享')}
                  className="flex w-full min-w-0 cursor-pointer items-center gap-3 rounded-xl bg-hover px-3 py-3 text-left hover:bg-active"
                >
                  <FileTypeIcon name={r.title} isDir={r.dir} className="h-8 w-8" />
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-body font-medium">{r.title}</span>
                    <span className="truncate text-caption text-subtle tabular-nums">{dayTime(r.at)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
