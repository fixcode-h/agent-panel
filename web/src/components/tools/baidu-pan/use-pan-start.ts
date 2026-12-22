import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import type { PanFile } from '@shared/tools/baidu-pan/schema'
import { keyOf } from '@shared/tools/baidu-pan/select'
import { call } from '@/lib/api/call'
import { toast } from '@/lib/toast'
import type { PanPage } from './use-baidu-pan'
import type { PanFiles } from './use-pan-files'

/** now 马上排队；night 夜里的时段才开始；client 只存到网盘，交给百度客户端下 */
export type PanHow = 'now' | 'night' | 'client'

/** 把选好的加进传输列表。下完一个不跳走，提示里给去看的按钮 */
export function usePanStart({
  page,
  files,
  dir,
  onTransfers,
}: {
  page: PanPage
  files: PanFiles
  dir: string
  onTransfers: () => void
}) {
  return async (sel: PanFile[], how: PanHow) => {
    const { list, from, picked, setPicked } = files
    if (!list || !sel.length) return
    // 正好是第一层的全部：交给百度整个转存，不用一个个报文件编号
    const keys = new Set(sel.map(keyOf))
    const whole =
      list.crumbs.length === 1 &&
      !list.more &&
      sel.length === list.items.length &&
      list.items.every((f) => keys.has(keyOf(f)))
    const o = await page.run('start', () =>
      call(C.panStart, {
        body: {
          ...(from === 'share' ? { link: list.link, pwd: list.pwd || undefined, all: whole } : {}),
          files: sel,
          via: how === 'client' ? 'client' : 'panel',
          when: how === 'night' ? 'night' : 'now',
          dir: dir.trim() || undefined,
        },
      }),
    )
    if (!o) return
    // 只去掉刚交出去的：行尾单独下一个时，已经勾好的别的文件留着
    setPicked(picked.filter((f) => !keys.has(keyOf(f))))
    const n = sel.length
    toast.success(
      how === 'client'
        ? t('正在存到你的网盘，存好后在传输列表里打开百度网盘去下')
        : how === 'night'
          ? t('{n} 项排到夜里 {time} 以后下', { n, time: o.settings.night.from })
          : t('{n} 项加进了传输列表', { n }),
      { action: { label: t('去看看'), onClick: onTransfers } },
    )
  }
}
