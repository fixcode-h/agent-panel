import { useEffect, useRef, useState } from 'react'
import type { Settings } from '@shared/schema'
import { sameValue, type SettingsPatch } from '@shared/setting-fields/patch'
import { api } from '@/lib/api'
import { onResourceChanged } from '@/lib/live/changed'

/** 内容没变的部分沿用原来的对象：只改一项时，跟着外观、CLI 走的 effect 和组件不用都重来一遍 */
function share(prev: Settings | null, next: Settings): Settings {
  if (!prev) return next
  const out = { ...next } as Record<string, unknown>
  let same = Object.keys(prev).length === Object.keys(next).length
  for (const [k, v] of Object.entries(prev)) {
    if (sameValue(v, out[k])) out[k] = v
    else same = false
  }
  return same ? prev : (out as Settings)
}

/**
 * 页面手上这份设置和服务端保持一致，不会退回旧的：
 * - 改动只提交改了的字段（合并规则见 shared/setting-fields/patch.ts），一个页面里的几次改动排队发，
 *   不然先发的后回来，页面又变回旧值；
 * - 别的页面改了就重新取。取的时候自己有改动在路上，取回来的可能是改之前的，等那次改动落定再取
 */
export function settingsSync(io: {
  get: () => Promise<Settings>
  patch: (p: SettingsPatch) => Promise<Settings>
  onChange: (s: Settings) => void
}) {
  let cur: Settings | null = null
  let queue: Promise<unknown> = Promise.resolve()
  let waiting = 0
  let sent = 0
  let reloading: Promise<unknown> | null = null
  let again = false
  const put = (s: Settings) => {
    const next = share(cur, s)
    if (next !== cur) io.onChange((cur = next))
    return next
  }

  const patch = async (p: SettingsPatch) => {
    sent++
    waiting++
    const mine = queue.then(() => io.patch(p)).then(put)
    queue = mine.catch(() => {})
    try {
      return await mine
    } finally {
      waiting--
    }
  }

  const load = async () => {
    for (;;) {
      while (waiting) await queue
      const before = sent
      const s = await io.get()
      if (sent === before) return put(s)
    }
  }

  /** 别的页面改了：正在取的时候又变了，取完再取一次 */
  const reload = () => {
    again = true
    return (reloading ??= (async () => {
      try {
        while (again) {
          again = false
          await load()
        }
      } finally {
        reloading = null
      }
    })())
  }
  return { patch, load, reload }
}

/** 全局设置：第一次由 DataProvider 和别的数据一起取（load），之后跟着服务端的「设置变了」重取 */
export function useSettingsSync(refreshClis: (force: boolean) => Promise<void>) {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [sync] = useState(() =>
    settingsSync({ get: api.settings, patch: api.patchSettings, onChange: (s) => setSettings(s) }),
  )
  // 取不到就保留现在的，断线重连、下次变化时会再取
  useEffect(() => onResourceChanged('settings', undefined, () => void sync.reload().catch(() => {})), [sync])

  // CLI 的开关、顺序、命令、用的 API 变了（不管是这个页面还是别处改的）：检测结果跟着换。
  // 不强制重新检测，每次保存都把各个 CLI 跑一遍会很慢；命令和环境变量变了服务端自己会重新检测
  const { clis, cliOrder, defaultCli, apis } = settings ?? {}
  const first = useRef(true)
  useEffect(() => {
    if (!clis) return
    // 第一次由 DataProvider 自己取
    if (first.current) first.current = false
    else void refreshClis(false).catch(() => {})
  }, [clis, cliOrder, defaultCli, apis, refreshClis])
  return { settings, loadSettings: sync.load, patchSettings: sync.patch }
}
