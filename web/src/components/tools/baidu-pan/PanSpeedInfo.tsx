import { Crown, MonitorDown, Moon } from 'lucide-react'
import { t } from '@shared/i18n'
import { Modal } from '@/components/ui/modal'

/** 速度的实话：这里不会比百度客户端快，要快有哪几条正规的路。依据见 ADR 0110 */
export function PanSpeedInfo({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const tips = [
    {
      icon: MonitorDown,
      title: t('热门资源交给百度客户端'),
      text: t(
        '勾好文件点「交给百度客户端」，再到客户端的「设置 → 传输」打开「下载提速」。各家测评从不到 2 MB/s 到 5 MB/s 不等，冷门文件基本没用。',
      ),
    },
    {
      icon: Moon,
      title: t('大文件排到夜里'),
      text: t('避开晚上的高峰，电脑和面板开着就行，到点自动开始。'),
    },
    {
      icon: Crown,
      title: t('急用就开会员'),
      text: t('会员的速度这里一样能用上，不用另外设置。'),
    },
  ]
  return (
    <Modal open={open} onOpenChange={onOpenChange} title={t('下载速度说明')} closeOnOutside>
      <div className="flex flex-col gap-1.5" data-pan-speed>
        <h3 className="text-heading font-semibold">{t('速度由百度按账号定')}</h3>
        <p className="text-body text-muted">
          {t(
            '这里和百度客户端一样快，不会更快。普通账号开多线程只能快一小会儿，之后几小时到几天在所有客户端都接近 0 速，所以普通账号一次只下一个。',
          )}
        </p>
      </div>
      <ul className="flex flex-col gap-4 pb-2">
        {tips.map((x) => (
          <li key={x.title} className="flex gap-3">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent-text">
              <x.icon className="h-4 w-4" />
            </span>
            <span className="flex flex-col gap-0.5">
              <span className="text-body font-medium">{x.title}</span>
              <span className="text-body text-muted">{x.text}</span>
            </span>
          </li>
        ))}
      </ul>
    </Modal>
  )
}
