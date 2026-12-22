import { useState } from 'react'
import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import type { PanOverview } from '@shared/tools/baidu-pan/schema'
import { call } from '@/lib/api/call'
import { useResource } from '@/lib/api/use-resource'
import { toast } from '@/lib/toast'
import type { ToolBadge } from '../registry'

/**
 * 小工具「百度网盘下载」页面的状态：服务端整份状态，安装、授权、下载进度都由服务端推过来，不轮询。
 * 每个动作的接口都返回新的整份，直接换上
 */
export function useBaiduPan() {
  const res = useResource(() => call(C.pan), {
    push: { event: 'baidu-pan', take: (p: { overview: PanOverview }) => p.overview },
  })
  /** 正在跑的动作名：按钮转成不可点，防止连点两次 */
  const [busy, setBusy] = useState('')

  /** 跑一个动作并换上返回的状态；出错弹提示，返回 undefined。name 给空串时不让别的按钮变灰（顺手存设置） */
  const run = async (name: string, fn: () => Promise<PanOverview>) => {
    if (name) setBusy(name)
    try {
      const o = await fn()
      res.set(o)
      return o
    } catch (e) {
      toast.error((e as Error).message)
      return undefined
    } finally {
      if (name) setBusy('')
    }
  }

  return { data: res.data, error: res.error, busy, run }
}

/** 小工具列表里那一行的现状：在下几个、排着几个。只看面板记着的，不为它去连百度查登录 */
export function usePanBadge(): ToolBadge | null {
  const jobs =
    useResource(() => call(C.pan, { query: { peek: 1 } }), {
      push: { event: 'baidu-pan', take: (p: { overview: PanOverview }) => p.overview },
    }).data?.jobs ?? []
  const live = jobs.filter((j) => j.status === 'saving' || j.status === 'downloading').length
  if (live) return { tone: 'run', text: t('{n} 个在下载', { n: live }) }
  const wait = jobs.filter((j) => j.status === 'waiting').length
  return wait ? { tone: 'wait', text: t('{n} 个在排队', { n: wait }) } : null
}

export type PanPage = ReturnType<typeof useBaiduPan>
