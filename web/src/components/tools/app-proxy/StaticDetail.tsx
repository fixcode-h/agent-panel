import { useState } from 'react'
import { Pencil, RefreshCw } from 'lucide-react'
import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import { formatDuration } from '@shared/summary'
import type { StaticProxy } from '@shared/tools/app-proxy/schema'
import { call } from '@/lib/api/call'
import { useNow } from '@/lib/useNow'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/input'
import { SplitPanes } from '@/components/ui/split-pane'
import { PaneSection } from '../frame/ToolFrame'
import { CheckStrip, EventList, Rule } from './bits'
import { StaticForm, throughOptions } from './ProxyForms'
import { ExitRule, ProxyHead, ProxyNotice, ProxyUsers, type ProxyProps } from './ProxyParts'
import { pageActions } from './use-app-proxy'
import { ago, ms, place, statusOf } from './view'

/** 一个静态 IP：最近一小时通不通、怎么连到它、谁走它 */
export function StaticDetail({ page, o, p, go }: ProxyProps<StaticProxy>) {
  const act = pageActions(page)
  const [editing, setEditing] = useState(false)
  const now = useNow(true, 15_000)
  const s = statusOf(o, p.id)
  const busy = o.busy.includes(p.id) || page.busy.includes(`check-${p.id}`)
  const same = s.exit?.ip === p.host
  const sub = !p.enabled
    ? t('打开后会先检测一遍')
    : s.exit
      ? s.state === 'down'
        ? t('断开前网站看到的是 {ip}', { ip: s.exit.ip })
        : same
          ? t('网站看到的就是它，{time}核对', { time: ago(s.exit.at, now) })
          : t('网站看到的是 {ip}，{time}核对', { ip: s.exit.ip, time: ago(s.exit.at, now) })
      : `${p.host}:${p.port}`
  const facts: [string, string][] = [
    [t('现在的延迟'), s.state === 'ok' ? ms(s.ms) : '—'],
    [t('网站看到的 IP'), (s.state === 'ok' && s.exit?.ip) || '—'],
    [t('位置'), place(s.exit) || '—'],
    [
      t('今天断过'),
      s.downToday.times
        ? t('{n} 次，{time}', { n: s.downToday.times, time: formatDuration(s.downToday.ms) || t('不到 1 秒') })
        : t('没有'),
    ],
  ]
  const link: [string, string][] = [
    [t('地址'), `${p.host}:${p.port}`],
    [t('协议'), p.protocol.toUpperCase()],
    [t('账号'), p.user || t('没填')],
    [t('密码'), t('加密存在本机')],
  ]
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-app-proxy-static={p.id}>
      <ProxyHead page={page} o={o} p={p} editLabel={t('改地址和密码')} onEdit={() => setEditing(true)} sub={sub}>
        <Button size="sm" variant="secondary" disabled={busy || !p.enabled} onClick={() => void act.check(p.id)}>
          <RefreshCw className={cn('h-3.5 w-3.5', busy && 'animate-spin')} />
          {t('重新检测')}
        </Button>
      </ProxyHead>
      <ProxyNotice page={page} o={o} p={p} />
      <SplitPanes
        id="tools-app-proxy-static"
        at="md"
        size="320px"
        min={260}
        mainMin={420}
        pane={
          <>
            <PaneSection title={t('走它的程序')} hint={t('关掉它，这些程序都不能联网')}>
              <ProxyUsers o={o} p={p} go={go} />
            </PaneSection>
            <PaneSection title={t('最近发生的事')} grow>
              <EventList events={o.events} of={p.id} />
            </PaneSection>
          </>
        }
      >
        <PaneSection title={t('最近一小时')} hint={t('每分钟从头到尾测一次')}>
          <CheckStrip checks={s.checks} now={now} />
          <Facts rows={facts} />
        </PaneSection>
        <PaneSection
          title={t('怎么连到它')}
          actions={
            <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
              <Pencil className="h-3.5 w-3.5" />
              {t('修改')}
            </Button>
          }
        >
          <Rule title={t('先经过')} note={t('前面垫一层订阅节点，从国内连更稳，网站看到的还是它')}>
            <div className="w-56">
              <Select
                size="sm"
                aria-label={t('先经过')}
                value={p.through}
                disabled={page.busy.includes('patch')}
                onChange={(e) =>
                  void page.run('patch', () =>
                    call(C.appProxyPatchProxy, { params: { id: p.id }, body: { through: e.target.value } }),
                  )
                }
                options={throughOptions(o.config)}
              />
            </div>
          </Rule>
          <ExitRule page={page} o={o} p={p} />
          <Facts rows={link} mono />
        </PaneSection>
      </SplitPanes>
      {editing && <StaticForm page={page} o={o} edit={p} onClose={() => setEditing(false)} />}
    </div>
  )
}

function Facts({ rows, mono }: { rows: [string, string][]; mono?: boolean }) {
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-3 pt-1 @lg:grid-cols-4">
      {rows.map(([k, v]) => (
        <div key={k} className="min-w-0">
          <dt className="text-footnote text-subtle">{k}</dt>
          <dd
            className={cn('mt-0.5 truncate text-body font-medium tabular-nums', mono && 'font-mono text-footnote')}
            title={v}
          >
            {v}
          </dd>
        </div>
      ))}
    </dl>
  )
}
