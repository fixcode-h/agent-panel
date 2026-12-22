import { t } from '@shared/i18n'
import { Card } from '@/components/ui/card'

/** 速度的实话：这里不会比百度客户端快，要快有哪几条正规的路。依据见 ADR 0110 */
export function PanSpeedCard() {
  const tips = [
    [
      t('热门资源交给百度客户端'),
      t(
        '选「交给百度客户端」，再到客户端的「设置 → 传输」打开「下载提速」。各家测评从不到 2 MB/s 到 5 MB/s 不等，冷门文件基本没用。',
      ),
    ],
    [t('大文件排到夜里'), t('避开晚上的高峰，电脑和面板开着就行，到点自动开始。')],
    [t('急用就开会员'), t('会员的速度这里一样能用上，不用另外设置。')],
  ]
  return (
    <Card padding="lg" className="flex flex-col gap-4" data-pan-speed>
      <div className="flex flex-col gap-1">
        <h3 className="text-heading font-semibold">{t('速度由百度按账号定')}</h3>
        <p className="text-body text-muted">
          {t(
            '这里和百度客户端一样快，不会更快。普通账号开多线程只能快一小会儿，之后几小时到几天在所有客户端都接近 0 速，所以普通账号一次只下一个。',
          )}
        </p>
      </div>
      <ul className="flex flex-col gap-3">
        {tips.map(([title, text]) => (
          <li key={title} className="flex flex-col gap-0.5">
            <span className="text-body font-medium">{title}</span>
            <span className="text-body text-muted">{text}</span>
          </li>
        ))}
      </ul>
    </Card>
  )
}
