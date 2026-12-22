import { useMemo, useState } from 'react'
import { AppWindow, FolderOpen, Zap } from 'lucide-react'
import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import { sameExe } from '@shared/tools/app-proxy/installed'
import type { AppCandidate, AppProxyProgram } from '@shared/tools/app-proxy/schema'
import { api } from '@/lib/api'
import { call } from '@/lib/api/call'
import { useResource } from '@/lib/api/use-resource'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { SearchBox } from '@/components/ui/search-box'
import { TabBar, TabItem } from '@/components/ui/tab-bar'
import { AppIcon } from './bits'
import { useAppIcons } from './use-apps'
import { fileName, shortPath } from './view'

export type Picked = Pick<AppCandidate, 'name' | 'exe' | 'cli'>
/** 弹窗里一列，第一次设置的整页上两列 */
const LIST = 'grid gap-x-8 @3xl:grid-cols-2'
type Tab = 'installed' | 'running' | 'file'

/**
 * 挑程序：默认是本机装的第三方程序（面板里的 Agent 排在最前），也能从正在运行的里挑，或者直接选一个文件。
 * 选了哪些由外面拿着，切页签、搜索都不会丢
 */
export function ProgramPicker({
  picked,
  onPick,
  existing,
  className,
}: {
  picked: Picked[]
  onPick: (list: Picked[]) => void
  /** 已经在名单里的，列出来但不能再选 */
  existing: AppProxyProgram[]
  className?: string
}) {
  const res = useResource(() => call(C.appProxyApps))
  const [tab, setTab] = useState<Tab>('installed')
  const [q, setQ] = useState('')
  const { data } = res
  const has = (exe: string) => picked.some((x) => sameExe(x.exe, exe))
  const added = (exe: string) => existing.some((x) => sameExe(x.exe, exe))
  const toggle = (a: Picked) =>
    onPick(
      has(a.exe) ? picked.filter((x) => !sameExe(x.exe, a.exe)) : [...picked, { name: a.name, exe: a.exe, cli: a.cli }],
    )
  const lists = useMemo(() => {
    const key = q.trim().toLowerCase()
    const hit = (a: AppCandidate) => !key || `${a.name} ${a.publisher} ${a.exe}`.toLowerCase().includes(key)
    return {
      agents: (data?.agents ?? []).filter(hit),
      installed: (data?.installed ?? []).filter(hit),
      running: (data?.running ?? []).filter(hit),
    }
  }, [data, q])
  const iconOf = useAppIcons(
    (tab === 'running' ? data?.running : tab === 'installed' ? data?.installed : [])?.map((a) => a.exe) ?? [],
  )
  const row = (a: AppCandidate) => (
    <Row
      key={`${a.cli}${a.exe}${a.name}`}
      a={a}
      icon={iconOf(a.exe)}
      checked={!!a.exe && (has(a.exe) || added(a.exe))}
      added={!!a.exe && added(a.exe)}
      onToggle={() => toggle(a)}
    />
  )
  const nothing = (list: AppCandidate[]) =>
    !list.length && (
      <p className="px-2 py-4 text-body text-subtle">{q ? t('没有符合的程序') : t('没有找到，试试「浏览文件」')}</p>
    )
  return (
    <div className={cn('@container flex min-h-0 flex-col', className)} data-app-proxy-picker={tab}>
      <TabBar label={t('从哪里选')} variant="underline" className="shrink-0">
        <TabItem
          active={tab === 'installed'}
          onSelect={() => setTab('installed')}
          icon={<AppWindow className="h-3.5 w-3.5" />}
        >
          {t('本机程序')}
        </TabItem>
        <TabItem active={tab === 'running'} onSelect={() => setTab('running')} icon={<Zap className="h-3.5 w-3.5" />}>
          {t('正在运行')}
        </TabItem>
        <TabItem active={tab === 'file'} onSelect={() => setTab('file')} icon={<FolderOpen className="h-3.5 w-3.5" />}>
          {t('浏览文件')}
        </TabItem>
      </TabBar>
      {tab === 'file' ? (
        <FromFile picked={picked} onPick={onPick} added={added} />
      ) : (
        <>
          <div className="shrink-0 py-3">
            <SearchBox live initial={q} placeholder={t('搜程序')} onSearch={setQ} />
          </div>
          <div className="-mx-2 min-h-0 flex-1 overflow-y-auto">
            {!data ? (
              <p className="px-2 py-4 text-body text-subtle">
                {res.error ? t('读取失败：{error}', { error: res.error.message }) : t('正在读本机装的程序…')}
              </p>
            ) : tab === 'running' ? (
              <>
                <ul className={LIST}>{lists.running.map(row)}</ul>
                {nothing(lists.running)}
              </>
            ) : (
              <>
                {lists.agents.length > 0 && (
                  <>
                    <Group>{t('面板里的 Agent')}</Group>
                    <ul className={LIST}>{lists.agents.map(row)}</ul>
                  </>
                )}
                <Group count={lists.installed.length}>{t('装在这台电脑上的')}</Group>
                <ul className={LIST} data-app-proxy-installed="">
                  {lists.installed.map(row)}
                </ul>
                {nothing(lists.installed)}
              </>
            )}
            {data?.note && <p className="px-2 py-2 text-footnote text-subtle">{data.note}</p>}
          </div>
        </>
      )}
    </div>
  )
}

const Group = ({ children, count }: { children: string; count?: number }) => (
  <h4 className="flex items-center gap-1.5 px-2 pt-2 pb-1 text-footnote font-semibold text-muted">
    {children}
    {!!count && <span className="font-mono text-caption font-normal text-subtle">{count}</span>}
  </h4>
)

function Row({
  a,
  icon,
  checked,
  added,
  onToggle,
}: {
  a: AppCandidate
  icon?: string
  checked: boolean
  added: boolean
  onToggle: () => void
}) {
  const off = added || !a.exe
  return (
    <li data-app={a.name}>
      {/* 整行都能点；勾选框自己是按钮，点它不再冒到行上算第二次 */}
      <div
        onClick={off ? undefined : onToggle}
        className={cn(
          'flex min-h-10 items-center gap-3 rounded-lg px-2 py-1.5',
          checked && !added && 'bg-sel/60',
          off ? 'opacity-60' : 'cursor-pointer hover:bg-hover',
        )}
        title={a.exe || a.why}
      >
        <span className="flex" onClick={(e) => e.stopPropagation()}>
          <Checkbox checked={checked} disabled={off} onChange={onToggle} ariaLabel={a.name} />
        </span>
        <span className="grid w-5 shrink-0 place-items-center">
          <AppIcon icon={icon} agent={!!a.cli} />
        </span>
        <span className="max-w-[55%] shrink-0 truncate text-body font-medium text-fg">{a.name}</span>
        <span className="ml-auto min-w-0 truncate text-right text-footnote text-subtle">
          {added ? t('已在名单里') : a.why || a.publisher || shortPath(a.exe)}
        </span>
      </div>
    </li>
  )
}

/** 直接选一个可执行文件：弹系统的选文件窗口，或者把路径粘贴进来 */
function FromFile({
  picked,
  onPick,
  added,
}: {
  picked: Picked[]
  onPick: (list: Picked[]) => void
  added: (exe: string) => boolean
}) {
  const [path, setPath] = useState('')
  const [picking, setPicking] = useState(false)
  const add = (files: string[]) => {
    const fresh = files
      .map((f) => f.trim().replace(/^"+|"+$/g, ''))
      .filter((f) => f && !added(f) && !picked.some((x) => sameExe(x.exe, f)))
    onPick([...picked, ...fresh.map((exe) => ({ name: fileName(exe).replace(/\.exe$/i, ''), exe, cli: '' }))])
    setPath('')
  }
  const browse = async () => {
    setPicking(true)
    try {
      add((await api.pickFiles()).files.map((f) => f.path))
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setPicking(false)
    }
  }
  return (
    <div className="flex flex-col gap-3 py-3">
      <div className="flex gap-2">
        <Input
          size="sm"
          value={path}
          onChange={(e) => setPath(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return
            e.preventDefault()
            add([path])
          }}
          placeholder={t('程序的完整路径，例如 D:\\Tools\\app.exe')}
          className="min-w-0 flex-1 font-mono"
          spellCheck={false}
          aria-label={t('程序的完整路径')}
        />
        <Button size="sm" variant="secondary" disabled={!path.trim()} onClick={() => add([path])}>
          {t('加上')}
        </Button>
        <Button size="sm" variant="secondary" disabled={picking} onClick={() => void browse()}>
          <FolderOpen className="h-3.5 w-3.5" />
          {t('浏览…')}
        </Button>
      </div>
      {picked.length ? (
        <ul className="-mx-2">
          {picked.map((a) => (
            <li key={a.exe} className="flex min-h-10 items-center gap-3 rounded-lg px-2 py-1.5">
              <Checkbox checked onChange={() => onPick(picked.filter((x) => x !== a))} ariaLabel={a.name} />
              <span className="shrink-0 text-body font-medium">{a.name}</span>
              <span className="ml-auto min-w-0 truncate font-mono text-footnote text-subtle" title={a.exe}>
                {shortPath(a.exe)}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-body text-subtle">{t('选中的程序会列在这里')}</p>
      )}
    </div>
  )
}
