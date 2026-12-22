import { t } from '@shared/i18n'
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
  if (page.error && !data)
    return (
      <p className="px-4 py-6 text-body text-warning md:px-8">
        {t('读取失败：{error}', { error: page.error.message })}
      </p>
    )
  if (!data) return <p className="px-4 py-6 text-body text-subtle md:px-8">{t('读取中…')}</p>
  const ready = data.cli.installed && !data.cli.tooOld && data.account.state === 'in'
  return (
    <div className="@container flex max-w-[1320px] flex-col gap-6 px-4 pt-6 pb-10 md:px-8 md:pt-7" data-pan-tool>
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
  )
}
