import { useSyncExternalStore } from 'react'

/** 窗口现在符不符合这条媒体查询，跟着窗口变。能用 Tailwind 断点写的不要用它，只给「换了宽度要换挂的位置」这种 */
export function useMedia(query: string) {
  return useSyncExternalStore(
    (cb) => {
      const m = window.matchMedia(query)
      m.addEventListener('change', cb)
      return () => m.removeEventListener('change', cb)
    },
    () => window.matchMedia(query).matches,
  )
}
