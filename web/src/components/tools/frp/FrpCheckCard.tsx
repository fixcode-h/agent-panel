import { useState } from 'react'
import { Check, CircleHelp, Download, Stethoscope, TriangleAlert, X } from 'lucide-react'
import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import type { FrpStep, RdpReport } from '@shared/tools/frp/schema'
import { call } from '@/lib/api/call'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { FoldBar } from '@/components/ui/fold-bar'
import { FrpSteps } from './FrpSteps'
import type { FrpPage } from './use-frp'

/** 连通测试（一段一段查到底卡在哪）、本机远程桌面检查、程序包和 frpc 日志 */
export function FrpCheckCard({ page }: { page: FrpPage }) {
  const { data, busy, run } = page
  const [test, setTest] = useState<FrpStep[] | null>(null)
  const [rdp, setRdp] = useState<RdpReport | null>(null)
  const [logOpen, setLogOpen] = useState(false)
  if (!data) return null
  const missing = data.packages.filter((p) => !p.ready)

  return (
    <Card padding="lg" className="flex flex-col gap-5" data-frp-check>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-heading font-semibold">{t('检查')}</h3>
        <div className="ml-auto flex gap-2">
          {data.windows && (
            <Button
              variant="secondary"
              size="sm"
              disabled={!!busy}
              onClick={() => void run('rdp', () => call(C.frpRdpCheck), false).then((r) => r && setRdp(r))}
            >
              {t('检查本机远程桌面')}
            </Button>
          )}
          <Button
            variant="secondary"
            size="sm"
            disabled={!!busy || !data.config.host}
            onClick={() =>
              void run('test', (pw) => call(C.frpConnTest, { body: pw })).then((r) => r && setTest(r.steps))
            }
          >
            <Stethoscope className="h-3.5 w-3.5" />
            {t('连通测试')}
          </Button>
        </div>
      </div>
      {!data.windows && (
        <p className="text-caption text-subtle">
          {t('这台电脑不是 Windows：远程桌面检查只在 Windows 上能做，映射别的端口照常可用')}
        </p>
      )}

      {rdp && (
        <ul className="flex flex-col gap-1.5" data-frp-rdp>
          {rdp.items.map((x) => (
            <li key={x.id} className="flex min-w-0 items-start gap-2.5">
              <span className="mt-0.5 shrink-0">
                {x.ok === null ? (
                  <CircleHelp className="h-4 w-4 text-subtle" />
                ) : x.ok ? (
                  <Check className="h-4 w-4 text-success" />
                ) : x.warn ? (
                  <TriangleAlert className="h-4 w-4 text-warning" />
                ) : (
                  <X className="h-4 w-4 text-danger" />
                )}
              </span>
              <span className="flex min-w-0 flex-col">
                <span className="text-body">{x.title}</span>
                {x.detail && <span className="text-caption whitespace-pre-line text-subtle">{x.detail}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}

      {test && <FrpSteps steps={test} />}

      <div className="flex flex-col gap-2 border-t pt-4">
        <div className="flex items-center gap-2">
          <span className="text-body font-medium">{t('程序包')}</span>
          <span className="text-caption text-subtle">
            {t('frp {version}，校验 SHA256 后才用', { version: data.version })}
          </span>
          {missing.length > 0 && (
            <Button
              variant="ghost"
              size="sm"
              className="ml-auto"
              disabled={!!busy || !!data.job?.running}
              onClick={() => void run('download', () => call(C.frpDownload, { body: {} }).then(page.setData), false)}
            >
              <Download className="h-3.5 w-3.5" />
              {t('先下载')}
            </Button>
          )}
        </div>
        <ul className="flex flex-col gap-1">
          {data.packages.map((p) => (
            <li key={p.name} className="flex min-w-0 items-center gap-2 text-body">
              <span className="w-12 shrink-0 font-mono">{p.name}</span>
              <span className="shrink-0 text-caption text-subtle">{p.platform}</span>
              <span
                className={p.ready ? 'min-w-0 truncate text-caption text-success' : 'text-caption text-muted'}
                title={p.path}
              >
                {p.ready ? t('已下载') : t('部署或启动时自动下载')}
              </span>
            </li>
          ))}
        </ul>
      </div>

      <div className="flex flex-col gap-2">
        <FoldBar open={logOpen} onToggle={() => setLogOpen((v) => !v)}>
          {t('frpc 日志（最近 {n} 行）', { n: String(data.frpc.log.length) })}
        </FoldBar>
        {logOpen && (
          <pre
            className="max-h-72 overflow-auto rounded-lg bg-sel/30 p-3 font-mono text-caption whitespace-pre-wrap"
            data-frp-log
          >
            {data.frpc.log.length ? data.frpc.log.join('\n') : t('还没有日志')}
          </pre>
        )}
      </div>
    </Card>
  )
}
