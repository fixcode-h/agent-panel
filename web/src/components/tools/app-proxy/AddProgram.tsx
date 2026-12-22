import { useState } from 'react'
import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import type { AppProxyOverview } from '@shared/tools/app-proxy/schema'
import { call } from '@/lib/api/call'
import { Button } from '@/components/ui/button'
import { Field, Select } from '@/components/ui/input'
import { Modal } from '@/components/ui/modal'
import { Spinner } from '@/components/ui/status-pill'
import { ProgramPicker, type Picked } from './ProgramPicker'
import type { AppProxyPage } from './use-app-proxy'
import { viaOptions } from './view'

/** 「添加程序」弹窗：没加进来的程序照常上网 */
export function AddProgram({
  page,
  o,
  onClose,
}: {
  page: AppProxyPage
  o: AppProxyOverview
  onClose: (id?: string) => void
}) {
  const [picked, setPicked] = useState<Picked[]>([])
  const [via, setVia] = useState('')
  const [error, setError] = useState('')
  const busy = page.busy.includes('add')
  const add = async () => {
    setError('')
    const old = o.config.programs.map((a) => a.id)
    const next = await page.run('add', () => call(C.appProxyAddPrograms, { body: { items: picked, via } }), setError)
    if (next) onClose(next.config.programs.find((a) => !old.includes(a.id))?.id)
  }
  return (
    <Modal
      open
      onOpenChange={(v) => !v && !busy && onClose()}
      title={t('添加程序')}
      size="md"
      className="h-[min(720px,calc(100dvh-3.75rem))]"
      footer={
        <>
          <span className="min-w-0 truncate text-footnote text-subtle">{t('没加进来的程序照常上网')}</span>
          <span className="flex-1" />
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => onClose()}>
            {t('取消')}
          </Button>
          <Button size="sm" variant="primary" disabled={!picked.length || busy} onClick={() => void add()}>
            {busy && <Spinner />}
            {picked.length ? t('添加 {n} 个', { n: picked.length }) : t('添加')}
          </Button>
        </>
      }
    >
      <ProgramPicker className="-mt-3 flex-1" picked={picked} onPick={setPicked} existing={o.config.programs} />
      {error && <p className="text-footnote text-danger">{error}</p>}
      <Field
        label={t('从哪里出去')}
        hint={t('加好后把这个程序关掉重开一次，它现在开着的连接才都改走代理')}
        className="shrink-0"
      >
        <Select value={via} onChange={(e) => setVia(e.target.value)} options={viaOptions(o)} />
      </Field>
    </Modal>
  )
}
