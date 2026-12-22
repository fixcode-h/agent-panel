import { createPortal } from 'react-dom'
import { CloudDownload, MonitorDown, Moon, X } from 'lucide-react'
import { t } from '@shared/i18n'
import { formatBytes } from '@shared/memory'
import type { PanFile } from '@shared/tools/baidu-pan/schema'
import { pickedSize } from '@shared/tools/baidu-pan/select'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { useMedia } from '@/components/ui/use-media'
import { PanSaveTo } from './PanSaveTo'
import type { PanPage } from './use-baidu-pan'
import type { PanHow } from './use-pan-start'

/** 勾了文件才从底下浮出来：选了多少、存到哪、怎么下 */
export function PanPickBar({
  page,
  picked,
  share,
  dir,
  onDir,
  onClear,
  onStart,
}: {
  page: PanPage
  picked: PanFile[]
  /** 来自分享链接：自己网盘里的本来就能在客户端下，不用再「交给」 */
  share: boolean
  dir: string
  onDir: (v: string) => void
  onClear: () => void
  onStart: (how: PanHow) => void
}) {
  const { size, partial } = pickedSize(picked)
  const n = picked.length
  const busy = !!page.busy
  const night = page.data?.settings.night
  // 窄屏是整页滚：页面外壳裁掉了溢出，吸底不起作用，勾了文件看不到这一条，所以挂到页面最外层固定在窗口底部
  const wide = useMedia('(min-width: 48rem)')
  const bar = (
    <div
      className={cn(
        'pointer-events-none z-20 flex justify-center px-4',
        wide ? 'sticky bottom-4 mt-auto pt-4' : 'fixed inset-x-0 bottom-4',
      )}
      data-pan-pickbar
    >
      <div className="frost-card pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-x-2 gap-y-1.5 rounded-2xl border border-pop-edge py-2 pr-2 pl-3 shadow-pop anim-pop">
        <IconButton icon={X} size="sm" label={t('取消选择')} onClick={onClear} />
        <span className="pr-2 text-body whitespace-nowrap tabular-nums" data-pan-picked>
          {!partial
            ? t('已选 {n} 项，共 {size}', { n, size: formatBytes(size) })
            : size
              ? t('已选 {n} 项，{size} 加文件夹', { n, size: formatBytes(size) })
              : t('已选 {n} 项', { n })}
        </span>
        <PanSaveTo page={page} dir={dir} onDir={onDir} />
        {share && (
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            title={t('只存到你的网盘，存好后一键打开百度客户端去下，热门资源能用上它的「下载提速」')}
            onClick={() => onStart('client')}
          >
            <MonitorDown className="h-4 w-4" />
            {t('交给百度客户端')}
          </Button>
        )}
        <Button
          variant="secondary"
          size="sm"
          disabled={busy}
          title={
            night &&
            t('{from} 到 {to} 之间自动开始，电脑和面板要开着。时段在传输列表里改', { from: night.from, to: night.to })
          }
          onClick={() => onStart('night')}
        >
          <Moon className="h-4 w-4" />
          {t('夜里下')}
        </Button>
        <Button
          size="sm"
          disabled={busy}
          title={share ? t('先存到你的网盘，再下到本机；下完网盘里那份还在') : t('直接下到本机，网盘里那份不动')}
          onClick={() => onStart('now')}
        >
          <CloudDownload className="h-4 w-4" />
          {t('下载')}
        </Button>
      </div>
    </div>
  )
  if (wide) return bar
  return (
    <>
      {/* 让最后几行能滚到浮条上面 */}
      <div aria-hidden className="h-32 shrink-0" />
      {createPortal(bar, document.body)}
    </>
  )
}
