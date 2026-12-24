import { useState } from 'react'
import { mountsContract as K } from '@shared/api-contract/mounts'
import type { AutostartState } from '@shared/autostart/schema'
import { t } from '@shared/i18n'
import { call } from '@/lib/api/call'
import { useResource } from '@/lib/api/use-resource'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { Switch } from '@/components/ui/switch'

/** 开关下面那一句：为什么用不了、现在指着哪、关掉之前要知道什么。没有要说的是空 */
function noteOf(s: AutostartState): string {
  if (s.why) return s.why
  if (s.other) return t('现在开机启动的是另一份面板：{path}。打开以后换成这一份。', { path: s.other })
  if (s.disabledBySystem) return t('在「任务管理器 → 启动应用」里被禁用了，打开时会一起解除。')
  return s.on ? t('登录后在后台启动，不会弹出浏览器。删掉面板文件夹之前，先把它关掉。') : ''
}

/**
 * 开机自动启动面板（ADR 0114）：标着「要开面板」的工具，面板开着才有用，所以放在那句说明旁边。
 * 开关和说明是并排的两块，外层是能换行的一行：说明占满整行，不挤着旁边的字
 */
export function AutostartSwitch() {
  const res = useResource<AutostartState>(() => call(K.autostart))
  const [busy, setBusy] = useState(false)
  const s = res.data
  const change = async (on: boolean) => {
    setBusy(true)
    try {
      res.set(await call(K.setAutostart, { body: { on } }))
    } catch (e) {
      toast.error((e as Error).message)
      await res.reload()
    } finally {
      setBusy(false)
    }
  }
  const off = !s?.supported || busy
  const note = s ? noteOf(s) : res.error && t('读取失败：{error}', { error: res.error.message })
  return (
    <>
      <label
        data-autostart={s ? (s.on ? 'on' : 'off') : undefined}
        className={cn('flex shrink-0 items-center gap-2.5 text-body text-fg', !off && 'cursor-pointer')}
      >
        <span className={cn(!s?.supported && 'text-subtle')}>{t('开机自动启动面板')}</span>
        <Switch
          checked={s?.on ?? false}
          disabled={off}
          className="disabled:cursor-not-allowed disabled:opacity-50"
          onCheckedChange={(on) => void change(on)}
        />
      </label>
      {note && <p className={cn('basis-full break-words', res.error && 'text-warning')}>{note}</p>}
    </>
  )
}
