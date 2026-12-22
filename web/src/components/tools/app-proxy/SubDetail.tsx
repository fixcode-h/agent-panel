import { useState } from 'react'
import { Gauge, RefreshCw } from 'lucide-react'
import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import { ymd } from '@shared/datetime'
import { formatBytes } from '@shared/memory'
import { AREAS, areaLabel, isNotice, OTHER_AREA } from '@shared/tools/app-proxy/areas'
import type { AppProxyNode, PatchProxy, SubProxy } from '@shared/tools/app-proxy/schema'
import { call } from '@/lib/api/call'
import { useNow } from '@/lib/useNow'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ChipGroup } from '@/components/ui/chip-group'
import { Progress } from '@/components/ui/progress'
import { Segmented } from '@/components/ui/segmented'
import { SplitPanes } from '@/components/ui/split-pane'
import { Switch } from '@/components/ui/switch'
import { PaneSection } from '../frame/ToolFrame'
import { Dot, EventList, Rule } from './bits'
import { SubForm } from './ProxyForms'
import { ExitRule, ProxyHead, ProxyNotice, ProxyUsers, type ProxyProps } from './ProxyParts'
import { pageActions } from './use-app-proxy'
import { ago, ms, statusOf } from './view'

/** 一个机场订阅：左边节点列表，右边用量、怎么挑节点、谁走它 */
export function SubDetail({ page, o, p, go }: ProxyProps<SubProxy>) {
  const [editing, setEditing] = useState(false)
  const now = useNow(true, 60_000)
  const nodes = (o.nodes[p.id] ?? []).filter((n) => !isNotice(n.name))
  const good = nodes.filter((n) => typeof n.ms === 'number').length
  const refreshing = page.busy.includes(`refresh-${p.id}`)
  const count = good ? t('{n} 个节点，{m} 个能用', { n: nodes.length, m: good }) : t('{n} 个节点', { n: nodes.length })
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-app-proxy-sub={p.id}>
      <ProxyHead
        page={page}
        o={o}
        p={p}
        editLabel={t('换订阅地址')}
        onEdit={() => setEditing(true)}
        sub={[count, p.updatedAt ? t('{time}更新，每 12 小时自动更新', { time: ago(p.updatedAt, now) }) : '']
          .filter(Boolean)
          .join(' · ')}
      >
        <Button
          size="sm"
          variant="secondary"
          disabled={refreshing}
          onClick={() => void page.run(`refresh-${p.id}`, () => call(C.appProxyRefreshSub, { params: { id: p.id } }))}
        >
          <RefreshCw className={cn('h-3.5 w-3.5', refreshing && 'animate-spin')} />
          {t('更新订阅')}
        </Button>
      </ProxyHead>
      <ProxyNotice page={page} o={o} p={p} />
      <SplitPanes
        id="tools-app-proxy-sub"
        at="md"
        size="320px"
        min={260}
        mainMin={420}
        pane={<Side page={page} o={o} p={p} go={go} />}
      >
        <Nodes page={page} o={o} p={p} nodes={nodes} />
      </SplitPanes>
      {editing && <SubForm page={page} edit={p} onClose={() => setEditing(false)} />}
    </div>
  )
}

const patchOf = (page: ProxyProps<SubProxy>['page'], id: string) => (body: PatchProxy) =>
  page.run('patch', () => call(C.appProxyPatchProxy, { params: { id }, body }))

function Side({ page, o, p, go }: ProxyProps<SubProxy>) {
  const patch = patchOf(page, p.id)
  const busy = page.busy.includes('patch')
  const u = p.usage
  const areas = [...AREAS.map((a) => a.id), OTHER_AREA].filter((id) => (o.nodes[p.id] ?? []).some((n) => n.area === id))
  return (
    <>
      {u && (
        <PaneSection title={t('流量')} data-app-proxy-usage="">
          <div>
            <p className="flex items-baseline gap-1.5">
              <span className="text-title font-semibold tabular-nums">
                {formatBytes(Math.max(0, u.total - u.used))}
              </span>
              <span className="text-footnote text-muted">{t('没用，共 {total}', { total: formatBytes(u.total) })}</span>
            </p>
            <Progress
              value={u.used}
              max={u.total}
              tone={u.used > u.total * 0.9 ? 'warning' : 'accent'}
              label={t('已用流量')}
              className="mt-2.5"
            />
            <p className="mt-2 text-footnote text-subtle">
              {[
                t('已用 {used}', { used: formatBytes(u.used) }),
                u.expire ? t('{day} 到期', { day: ymd(new Date(u.expire)) }) : '',
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>
        </PaneSection>
      )}
      <PaneSection title={t('怎么挑节点')}>
        <Segmented
          fill
          label={t('怎么挑节点')}
          value={p.mode}
          onChange={(mode) =>
            void patch({ mode, ...(mode === 'pick' && !p.node ? { node: statusOf(o, p.id).node } : {}) })
          }
          options={[
            { id: 'auto', label: t('自动挑最快') },
            { id: 'pick', label: t('固定一个') },
          ]}
        />
        {p.mode === 'auto' ? (
          areas.length > 1 && (
            <div className="flex flex-col gap-2">
              <p className="text-body">{t('只在这些地区里挑')}</p>
              <ChipGroup
                multiple
                size="sm"
                label={t('只在这些地区里挑')}
                value={p.areas}
                onChange={(v) => void patch({ areas: v })}
                options={areas.map((id) => ({ id, label: areaLabel(id), disabled: busy }))}
              />
              {!p.areas.length && <p className="text-footnote text-subtle">{t('一个都不选就是不限地区')}</p>}
            </div>
          )
        ) : (
          <Rule
            title={t('断了自动换下一个')}
            note={
              p.node
                ? t('固定用「{node}」。在左边点别的节点就换过去', { node: p.node })
                : t('在左边点一个节点就固定用它')
            }
          >
            <Switch
              checked={p.autoNext}
              disabled={busy}
              onCheckedChange={(v) => void patch({ autoNext: v })}
              aria-label={t('断了自动换下一个')}
            />
          </Rule>
        )}
        <ExitRule page={page} o={o} p={p} />
      </PaneSection>
      <PaneSection title={t('走它的程序')} hint={t('关掉它，这些程序都不能联网')}>
        <ProxyUsers o={o} p={p} go={go} />
      </PaneSection>
      <PaneSection title={t('最近发生的事')} grow>
        <EventList events={o.events} of={p.id} />
      </PaneSection>
    </>
  )
}

function Nodes({ page, o, p, nodes }: Omit<ProxyProps<SubProxy>, 'go'> & { nodes: AppProxyNode[] }) {
  const act = pageActions(page)
  const patch = patchOf(page, p.id)
  const [area, setArea] = useState('')
  const using = statusOf(o, p.id).node
  const testing = o.busy.includes(p.id) || page.busy.includes(`check-${p.id}`)
  const areas = [...AREAS.map((a) => a.id), OTHER_AREA].filter((id) => nodes.some((n) => n.area === id))
  const rows = nodes.filter((n) => !area || n.area === area)
  const top = Math.max(300, ...nodes.map((n) => n.ms ?? 0))
  // 挑节点的范围之外的淡一点：自动挑不会选到它
  const out = (n: AppProxyNode) => p.mode === 'auto' && p.areas.length > 0 && !p.areas.includes(n.area)
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-4 py-2 md:px-5">
        {areas.length > 1 && (
          <Segmented
            size="sm"
            label={t('地区')}
            value={area}
            onChange={setArea}
            options={[{ id: '', label: t('全部') }, ...areas.map((id) => ({ id, label: areaLabel(id) }))]}
          />
        )}
        <Button
          size="sm"
          variant="ghost"
          className="ml-auto"
          disabled={testing || !p.enabled}
          onClick={() => void act.check(p.id)}
        >
          <Gauge className="h-3.5 w-3.5" />
          {testing ? t('正在测速') : t('全部测速')}
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto" data-app-proxy-nodes="">
        <table className="w-full text-body">
          <tbody>
            {rows.map((n) => {
              const now = n.name === using
              return (
                <tr
                  key={n.name}
                  data-node={n.name}
                  className={cn(
                    'group border-b border-line/60',
                    now ? 'bg-accent-soft/50' : 'hover:bg-hover',
                    out(n) && 'opacity-50',
                  )}
                >
                  <td className="h-10 max-w-0 pl-4 md:pl-5">
                    <span className="flex items-center gap-2.5">
                      <Dot tone={n.ms === null ? 'err' : n.ms === undefined ? 'idle' : 'ok'} />
                      <span className={cn('truncate', n.ms === null && 'text-subtle')} title={n.name}>
                        {n.name}
                      </span>
                      {now && <Badge tone="accent">{t('在用')}</Badge>}
                      {p.mode === 'pick' && p.node === n.name && !now && <Badge>{t('固定用它')}</Badge>}
                    </span>
                  </td>
                  <td className="hidden w-24 px-3 text-footnote text-subtle @xl:table-cell">{n.type}</td>
                  <td className="w-24 pr-2 text-right">
                    {!(p.mode === 'pick' && p.node === n.name) && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
                        disabled={page.busy.includes('patch')}
                        onClick={() => void patch({ mode: 'pick', node: n.name })}
                      >
                        {t('固定用它')}
                      </Button>
                    )}
                  </td>
                  <td className="w-[30%] pr-4 md:pr-5">
                    <span className="flex items-center gap-3">
                      <span className="hidden h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-sel @lg:block">
                        {typeof n.ms === 'number' && (
                          <span
                            className="block h-full rounded-full bg-success/70"
                            style={{ width: `${Math.max(4, (n.ms / top) * 100)}%` }}
                          />
                        )}
                      </span>
                      <span
                        className={cn(
                          'ml-auto w-14 shrink-0 text-right text-footnote tabular-nums',
                          n.ms === null ? 'text-danger' : 'text-muted',
                        )}
                      >
                        {n.ms === null ? t('连不上') : n.ms === undefined ? '—' : ms(n.ms)}
                      </span>
                    </span>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        {!rows.length && (
          <p className="px-4 py-6 text-body text-subtle md:px-5">{t('没有节点，点「更新订阅」再取一次')}</p>
        )}
      </div>
    </div>
  )
}
