import { useState } from 'react'

const kept = new Map<string, Record<string, boolean>>() // 模块状态：会话，勾过、展开过什么；刷新页面后按默认

/**
 * 离开这一页再回来还在的一组开关：勾到一半点原话去看那次对话是最常见的路，回来全变回默认等于白勾。
 * 存在内存里就够，不写本机偏好——条目记下以后这些就没用了
 */
export function useKept(key: string): [Record<string, boolean>, (id: string, on: boolean) => void] {
  const [flags, setFlags] = useState(() => kept.get(key) ?? {})
  const put = (id: string, on: boolean) => {
    const next = { ...(kept.get(key) ?? {}), [id]: on }
    kept.set(key, next)
    setFlags(next)
  }
  return [flags, put]
}
