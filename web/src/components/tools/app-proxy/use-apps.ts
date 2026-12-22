import { useEffect, useState } from 'react'
import { toolsContract as C } from '@shared/api-contract/tools'
import { call } from '@/lib/api/call'

// 模块状态：缓存，取过的图标按路径记着，切换页签和重开弹窗不重取
const cache = new Map<string, string>()

/** 一批程序的图标（data: 地址）。读图标慢，和名单分开取；取不到就没有，界面用默认图标 */
export function useAppIcons(files: string[]) {
  const [, redraw] = useState(0)
  const need = files.filter((f) => f && !cache.has(f))
  const key = need.join('\n')
  useEffect(() => {
    if (!key) return
    let gone = false
    const list = key.split('\n')
    // 先占住位置，免得别处同时要同一批
    for (const f of list) cache.set(f, '')
    call(C.appProxyIcons, { body: { files: list.slice(0, 400) } }).then(
      (got) => {
        for (const [f, icon] of Object.entries(got)) cache.set(f, icon)
        if (!gone) redraw((n) => n + 1)
      },
      // 没取到就用默认图标，下次打开再试
      () => list.forEach((f) => cache.delete(f)),
    )
    return () => {
      gone = true
    }
  }, [key])
  return (file: string) => cache.get(file) || undefined
}
