import { useState } from 'react'
import { toolsContract as C } from '@shared/api-contract/tools'
import type { PanOverview } from '@shared/tools/baidu-pan/schema'
import { call } from '@/lib/api/call'
import { useResource } from '@/lib/api/use-resource'
import { toast } from '@/lib/toast'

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

  /** 跑一个动作并换上返回的状态；出错弹提示，返回 undefined */
  const run = async (name: string, fn: () => Promise<PanOverview>) => {
    setBusy(name)
    try {
      const o = await fn()
      res.set(o)
      return o
    } catch (e) {
      toast.error((e as Error).message)
      return undefined
    } finally {
      setBusy('')
    }
  }

  return { data: res.data, error: res.error, busy, run }
}

export type PanPage = ReturnType<typeof useBaiduPan>
