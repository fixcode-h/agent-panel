import { useEffect, useRef, useState, type SetStateAction } from 'react'
import type { Settings } from '@shared/schema'
import { useData } from '@/lib/data'
import { useAutosave } from '@/lib/useAutosave'
import { adopt, openForm, pendingPatch, saved, type FormState } from '@/components/settings/draft-sync'
import type { SettingsDraft, SettingsForm } from '@/components/settings/settings-value'

/** 改草稿里的一块 */
export type SetDraft = <K extends keyof SettingsDraft>(k: K) => (v: SetStateAction<SettingsDraft[K]>) => void
/** 改 SettingsForm 里的一块：各分区只拿到自己那一块的 setter */
export type SetPart = <K extends keyof SettingsForm>(k: K) => (v: SetStateAction<SettingsForm[K]>) => void

const next = <T>(v: SetStateAction<T>, cur: T) => (typeof v === 'function' ? (v as (cur: T) => T)(cur) : v)

/** 设置页的草稿：自动保存改了的字段，别处改了设置时没动过的项跟着变（规则在 draft-sync.ts） */
export function useSettingsForm(initial: Settings) {
  const { settings, patchSettings } = useData()
  const [state, render] = useState(() => openForm(initial))
  // 以它为准，state 只管渲染：保存是异步的，回来时要接着最新的草稿算，不是发出时那一次渲染的
  const form = useRef(state)
  const update = (fn: (f: FormState) => FormState) => {
    const f = fn(form.current)
    if (f !== form.current) render((form.current = f))
  }
  const live = useRef(settings)
  live.current = settings
  const saving = useRef<Promise<unknown> | null>(null)

  const setDraft: SetDraft = (k) => (v) =>
    update((f) => {
      const x = next(v, f.cur[k])
      return x === f.cur[k] ? f : { ...f, cur: { ...f.cur, [k]: x } }
    })
  const setPart: SetPart = (k) => (v) => setDraft('form')((p) => ({ ...p, [k]: next(v, p[k]) }))

  /** 马上存；上一次还没回来就等它落定，再按那时候的差存 */
  const save = async () => {
    while (saving.current) await saving.current.catch(() => {})
    const { cur } = form.current
    const patch = pendingPatch(form.current)
    if (!Object.keys(patch).length) return
    saving.current = patchSettings(patch)
    try {
      const s = (await saving.current) as Settings
      saving.current = null
      update((f) => saved(f, cur, patch, s))
    } catch (e) {
      saving.current = null
      // 存的这段时间里别处改的没跟（见下面），补上；没存上的改动还在草稿里
      const now = live.current
      if (now) update((f) => adopt(f, now))
      throw e
    }
  }

  useEffect(() => {
    // 自己的保存还在路上时不跟：分不清哪些是别处改的，等它回来一起算
    if (settings && !saving.current) update((f) => adopt(f, settings))
    // 只在设置变化时跟；update 每次渲染都是新的，读写的是同一个 ref
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [settings])

  // 数字项填错时不算改动，其他设置照常保存
  const status = useAutosave(pendingPatch(state), save, true, NOTHING)
  return { draft: state.cur, setDraft, setPart, save, status }
}

/** 没有改动 */
const NOTHING = {}
