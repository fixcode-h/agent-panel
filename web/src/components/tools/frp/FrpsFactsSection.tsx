import type { ReactNode } from 'react'
import { t } from '@shared/i18n'
import { PaneSection } from '../frame/ToolFrame'
import { mb, shortTime } from './frps-view'
import type { FrpPage } from './use-frp'
import type { Frps } from './use-frps'

/** 服务器上 frps 的几项细节：版本、端口、自启、内存……没查到或没装时整节不显示 */
export function FrpsFactsSection({ page, frps }: { page: FrpPage; frps: Frps }) {
  const { s, known, outdated } = frps
  const { data } = page
  if (!data || !s || !known) return null
  return (
    <PaneSection
      title={t('服务器上的 frps')}
      hint={t('{time} 查的', { time: new Date(s.checkedAt).toLocaleTimeString() })}
      data-frps-facts=""
    >
      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 @md:grid-cols-3">
        <Fact label={t('版本')}>
          <span className={outdated ? 'text-warning' : ''}>{s.version}</span>
          {outdated && <span className="text-caption text-subtle"> → {data.version}</span>}
        </Fact>
        <Fact label={t('连接端口 {port}', { port: String(data.config.bindPort) })}>
          <span className={s.listening ? 'text-success' : 'text-danger'}>
            {s.listening ? t('在监听') : t('没在监听')}
          </span>
        </Fact>
        <Fact label={t('开机自启')}>{s.enabled ? t('已开') : t('没开')}</Fact>
        <Fact label={t('启动于')}>
          <span title={s.since}>{s.since ? shortTime(s.since) : '—'}</span>
        </Fact>
        <Fact label={t('内存')}>{s.memory ? mb(s.memory) : '—'}</Fact>
        <Fact label={t('系统')}>
          <span title={`${s.os} ${s.arch}`}>{[s.os, s.arch].filter(Boolean).join(' · ') || '—'}</span>
        </Fact>
      </dl>
    </PaneSection>
  )
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-caption text-subtle">{label}</dt>
      <dd className="min-w-0 truncate text-body">{children}</dd>
    </div>
  )
}
