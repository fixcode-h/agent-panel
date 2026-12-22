import { t } from '@shared/i18n'
import { cn } from '@/lib/utils'
import { ToolFrame } from '../frame/ToolFrame'
import { PanAccountBar } from './PanAccountBar'
import { PanPickCard } from './PanPickCard'
import { PanQueue } from './PanQueue'
import { PanSetupCard } from './PanSetupCard'
import { PanSpeedCard } from './PanSpeedCard'
import { useBaiduPan } from './use-baidu-pan'

/**
 * 小工具「百度网盘下载」：贴分享链接，经百度官方命令行 bdpan 先存到自己的网盘、再排队下到本机（ADR 0110）。
 * 不做「破解限速」：速度由百度按账号身份定，页面上直说，只列正规的提速办法。
 * 左边选要下什么、怎么下，右边是队列；没装好命令行、没授权之前左边换成两步引导
 */
export function BaiduPanTool() {
  const page = useBaiduPan()
  const { data } = page
  if (!data)
    return (
      <ToolFrame>
        <p className={cn('px-4 py-6 text-body md:px-5', page.error ? 'text-warning' : 'text-subtle')}>
          {page.error ? t('读取失败：{error}', { error: page.error.message }) : t('读取中…')}
        </p>
      </ToolFrame>
    )
  const ready = data.cli.installed && !data.cli.tooOld && data.account.state === 'in'
  return (
    <ToolFrame>
      <div
        className="@container flex min-h-0 flex-1 flex-col gap-6 px-4 pt-5 pb-10 md:overflow-y-auto md:px-5"
        data-pan-tool
      >
        {ready && <PanAccountBar page={page} />}
        <div className="grid items-start gap-6 @4xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
          <div className="flex min-w-0 flex-col gap-6">
            {ready ? <PanPickCard page={page} /> : <PanSetupCard page={page} />}
          </div>
          <div className="flex min-w-0 flex-col gap-6">
            <PanQueue page={page} />
            <PanSpeedCard />
          </div>
        </div>
      </div>
    </ToolFrame>
  )
}
