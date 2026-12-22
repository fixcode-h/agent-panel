import { useState } from 'react'
import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import { call } from '@/lib/api/call'
import { Input } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import type { PanPage } from './use-baidu-pan'

/** now 马上排队；night 夜里的时段才开始；client 只存到网盘，交给百度客户端下 */
export type PanHow = 'now' | 'night' | 'client'

/** 怎么下：现在、夜里、交给百度客户端，和存到哪 */
export function PanHowFields({
  page,
  how,
  onHow,
  share,
  dir,
  onDir,
}: {
  page: PanPage
  how: PanHow
  onHow: (v: PanHow) => void
  /** 来自分享链接：自己网盘里的本来就能在客户端下，不用再「交给」 */
  share: boolean
  dir: string
  onDir: (v: string) => void
}) {
  const { data, run } = page
  const [night, setNight] = useState(data?.settings.night ?? { from: '00:00', to: '08:00' })
  if (!data) return null
  const saveNight = (v: typeof night) => {
    setNight(v)
    // 时间框清空时是空串，等填完整了再存
    if (v.from && v.to) void run('settings', () => call(C.panSettings, { body: { ...data.settings, night: v } }))
  }
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <span className="text-body font-medium">{t('怎么下')}</span>
        <Segmented<PanHow>
          label={t('怎么下')}
          value={how}
          onChange={onHow}
          options={[
            { id: 'now', label: t('现在下') },
            { id: 'night', label: t('夜里下') },
            ...(share ? [{ id: 'client' as const, label: t('交给百度客户端') }] : []),
          ]}
          className="w-fit max-w-full"
        />
        {how === 'night' ? (
          <div className="flex flex-wrap items-center gap-2 text-caption text-subtle">
            <Input
              type="time"
              size="sm"
              className="w-28"
              value={night.from}
              aria-label={t('夜里从几点开始')}
              onChange={(e) => saveNight({ ...night, from: e.target.value })}
            />
            {t('到')}
            <Input
              type="time"
              size="sm"
              className="w-28"
              value={night.to}
              aria-label={t('夜里到几点为止')}
              onChange={(e) => saveNight({ ...night, to: e.target.value })}
            />
            <span>{t('这段时间里自动开始，电脑和面板要开着；到点没下完的会下完')}</span>
          </div>
        ) : (
          <span className="text-caption text-subtle">
            {how === 'now'
              ? share
                ? t('先存到你的网盘，再下到本机；下完网盘里那份还在')
                : t('直接下到本机，网盘里那份不动')
              : t('只存到你的网盘，存好后一键打开百度客户端去下，热门资源能用上它的「下载提速」')}
          </span>
        )}
      </div>
      {how !== 'client' && (
        <label className="flex min-w-0 flex-col gap-1.5">
          <span className="text-body font-medium">{t('保存到')}</span>
          <Input
            value={dir}
            onChange={(e) => onDir(e.target.value)}
            placeholder={data.defaultDir}
            className="font-mono text-body"
            spellCheck={false}
            aria-label={t('保存到')}
          />
        </label>
      )}
    </div>
  )
}
