import { local } from '@/lib/prefs'
import { useEffect } from 'react'
import { outcomeOf } from '@shared/schedule'
import type { Schedule } from '@shared/schedule'
import { t } from '@shared/i18n'
import { api } from './api'
import { useNav } from './data'
import { notifyEnabled } from './notify'
import { onResourceChanged } from './live/changed'
import { toast } from './toast'

const SEEN_KEY = 'schedule-alerts-seen'

/** 一次「出问题」的身份：同一个计划同一次错过 / 失败只提醒一次，下一次出问题再提醒 */
const keyOf = (s: Schedule) => {
  const o = outcomeOf(s)
  if (o === 'missed') return `${s.id}:missed:${s.missedAt}`
  if (o === 'blocked') return `${s.id}:blocked:${s.blockedAt}`
  if (o === 'error') return `${s.id}:error:${s.lastError}`
  return ''
}

function readSeen(): Set<string> {
  try {
    return new Set(JSON.parse(local.get(SEEN_KEY) ?? '[]') as string[])
  } catch {
    return new Set()
  }
}
function writeSeen(keys: Set<string>) {
  // 只留最近的一批，免得无限长
  local.set(SEEN_KEY, JSON.stringify([...keys].slice(-200)))
}

/**
 * 计划错过、启动失败、上游没成功时提醒用户。以前只在计划页留一个徽标：
 * 面板没开着的时候错过的计划，用户不去计划页就一直不知道。
 * 打开面板时查一次，之后计划有写入时服务端会通知（shared/live/changed.ts），跟着再查，不定时来问；
 * 有浏览器通知权限且标签页在后台时发系统通知
 */
export function useScheduleAlerts() {
  const { go } = useNav()
  useEffect(() => {
    let stopped = false
    const check = async () => {
      // 标签页在后台又发不了系统通知：先不查（查了会记成已提醒，用户回来却看不到），回到前台时再查
      if (document.hidden && !notifyEnabled()) return
      const list = await api.schedules().catch(() => null)
      if (!list || stopped) return
      const seen = readSeen()
      const fresh = list.filter((s) => s.enabled && keyOf(s) && !seen.has(keyOf(s)))
      if (!fresh.length) return
      for (const s of fresh) seen.add(keyOf(s))
      writeSeen(seen)
      const names = fresh.map((s) => `「${s.name}」`).join('、')
      const text =
        fresh.length === 1
          ? outcomeOf(fresh[0]) === 'error'
            ? t('计划{names}没能启动：{error}', { names, error: fresh[0].lastError })
            : t('计划{names}到点时没有执行（面板没在运行或上游没成功）', { names })
          : t('{n} 个计划出了问题：{names}', { n: fresh.length, names })
      toast.warning(text, { action: { label: t('查看'), onClick: () => go({ page: 'schedules' }) } })
      if (notifyEnabled() && document.hidden) new Notification(t('计划出了问题'), { body: text })
    }
    void check()
    const off = onResourceChanged('schedules', undefined, () => void check())
    const onVisible = () => !document.hidden && void check()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      stopped = true
      off()
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [go])
}
