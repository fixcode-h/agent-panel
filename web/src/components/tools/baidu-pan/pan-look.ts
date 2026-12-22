import { useState } from 'react'
import { PAN_SORTS, type PanSort } from '@shared/tools/baidu-pan/view'
import { local } from '@/lib/prefs'

const KEY = 'tools:baidu-pan'
export interface PanLook {
  view: 'list' | 'grid'
  sort: PanSort
}

/** 列表还是图标、按什么排：记在本机，两个文件视图共用（设置 · 界面状态里能重置） */
export function usePanLook() {
  const [look, setLook] = useState<PanLook>(() => {
    const v = local.json<Partial<PanLook>>(KEY, {})
    const key = PAN_SORTS.find((k) => k === v.sort?.key) ?? 'name'
    return { view: v.view === 'grid' ? 'grid' : 'list', sort: { key, desc: !!v.sort?.desc } }
  })
  const set = (patch: Partial<PanLook>) => {
    const next = { ...look, ...patch }
    setLook(next)
    local.setJson(KEY, next)
  }
  return [look, set] as const
}
