import { useEffect, useState } from 'react'
import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import type { FrpsDiff } from '@shared/tools/frp/schema'
import { call } from '@/lib/api/call'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/status-pill'
import type { FrpPage } from './use-frp'

/**
 * 同步前先对一遍：服务器上的 frps 配置 / 版本和本机要下发的，改了的行标出来，确认了才同步。
 * 没有差异时也允许同步（例如服务器上的服务被人停了，同步会重启它）
 */
export function FrpSyncDiff({ page, onClose }: { page: FrpPage; onClose: () => void }) {
  const [diff, setDiff] = useState<FrpsDiff | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    void page
      .run('preview', (pw) => call(C.frpSyncPreview, { body: pw }))
      .then((d) => (d ? setDiff(d) : setFailed(true)))
    // 打开时对一次；之后改了参数要重新打开
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  if (failed) {
    onClose()
    return null
  }
  return (
    <div className="flex flex-col gap-3 rounded-lg bg-sel/30 p-4" data-frp-sync-diff>
      <span className="text-body font-medium">{t('同步前对比')}</span>
      {!diff ? (
        <span className="flex items-center gap-2 text-body text-muted">
          <Spinner className="text-run" />
          {t('正在读服务器上的配置…')}
        </span>
      ) : (
        <>
          {diff.missing && (
            <p className="text-body text-warning">{t('服务器上读不到 frps 配置，同步会按本机参数重新写一份')}</p>
          )}
          <table className="w-full text-body">
            <thead>
              <tr className="text-left text-xs text-muted">
                <th className="py-1 pr-3 font-normal">{t('项')}</th>
                <th className="py-1 pr-3 font-normal">{t('服务器上')}</th>
                <th className="py-1 font-normal">{t('同步后')}</th>
              </tr>
            </thead>
            <tbody>
              {diff.rows.map((r) => (
                <tr key={r.key} className={cn(r.changed && 'text-accent-text')} data-changed={r.changed || undefined}>
                  <td className="py-1 pr-3">{r.label}</td>
                  <td className="py-1 pr-3 font-mono">{r.server || '—'}</td>
                  <td className="py-1 font-mono">{r.local}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {diff.newRules.length > 0 && (
            <p className="text-caption whitespace-pre-line text-muted">
              {t('安全组还要放行：\n{rules}', { rules: diff.newRules.join('\n') })}
            </p>
          )}
          {!diff.changed && (
            <p className="text-caption text-subtle">{t('参数没有变化，同步只会重启服务器上的 frps')}</p>
          )}
        </>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={onClose}>
          {t('取消')}
        </Button>
        <Button
          size="sm"
          disabled={!diff || !!page.busy}
          onClick={() =>
            void page.run('sync', (pw) => call(C.frpSync, { body: pw }).then(page.setData)).then(() => onClose())
          }
        >
          {diff?.uploadBinary ? t('上传新版本并同步') : t('同步')}
        </Button>
      </div>
    </div>
  )
}
