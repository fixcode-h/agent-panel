import { Check, CircleHelp, Download, Stethoscope, TriangleAlert, X } from 'lucide-react'
import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import { call } from '@/lib/api/call'
import { Button } from '@/components/ui/button'
import { PaneSection } from '../frame/ToolFrame'
import { ToolSteps } from '../frame/ToolSteps'
import type { FrpChecks } from './use-frp-checks'
import type { FrpPage } from './use-frp'

/** 连通测试（一段一段查到底卡在哪）和本机远程桌面检查的每一项结果 */
export function FrpCheckSection({ page, checks }: { page: FrpPage; checks: FrpChecks }) {
  const { data, busy } = page
  const { rdp, test } = checks
  if (!data) return null
  return (
    <PaneSection
      title={t('检查')}
      actions={
        <Button
          variant="secondary"
          size="sm"
          disabled={!!busy || !data.config.host}
          onClick={() => void checks.runTest()}
        >
          <Stethoscope className="h-3.5 w-3.5" />
          {t('连通测试')}
        </Button>
      }
      data-frp-check=""
    >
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

      {test && <ToolSteps steps={test} />}
      {!rdp && !test && (
        <p className="text-caption text-subtle">
          {t('连不上时点「连通测试」：从本机到云服务器、再到公网端口，一段一段试，告诉你卡在哪、怎么处理')}
        </p>
      )}
    </PaneSection>
  )
}

/** 程序包：frpc 在本机跑，frps 部署时上传到服务器 */
export function FrpPackagesSection({ page }: { page: FrpPage }) {
  const { data, busy, run } = page
  if (!data) return null
  const missing = data.packages.some((p) => !p.ready)
  return (
    <PaneSection
      title={t('程序包')}
      hint={t('frp {version}，校验 SHA256 后才用', { version: data.version })}
      actions={
        missing && (
          <Button
            variant="ghost"
            size="sm"
            disabled={!!busy || !!data.job?.running}
            onClick={() => void run('download', () => call(C.frpDownload, { body: {} }).then(page.setData), false)}
          >
            <Download className="h-3.5 w-3.5" />
            {t('先下载')}
          </Button>
        )
      }
      data-frp-packages=""
    >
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
    </PaneSection>
  )
}
