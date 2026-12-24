import { useCallback, useEffect, useState } from 'react'
import type { BundledSkill } from '@shared/library'
import { api } from './api'

/** Skills 页地址的第三段（哪一份）写它：打开自带 Skill 那一页的这个技能。面板里的、各 Agent 目录里的写各自的 id */
export const BUNDLED_COPY = '@bundled'

/**
 * 自带 Skill 列表：左栏列表、右详情页共用一份。面板目录里的副本自动装、总是最新（ADR 0100），
 * 这里只读列表；装到 Agent、改生效方式后由调用方 load() 重读
 */
export function useBundledSkills() {
  const [items, setItems] = useState<BundledSkill[] | null>(null)
  const [error, setError] = useState('')

  const load = useCallback(
    () =>
      api
        .bundledSkills()
        .then((d) => {
          setItems(d.items)
          setError('')
        })
        .catch((e) => setError((e as Error).message)),
    [],
  )

  useEffect(() => {
    void load()
  }, [load])

  return { items, error, load }
}
