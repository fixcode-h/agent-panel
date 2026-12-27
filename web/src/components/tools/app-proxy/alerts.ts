import { useEffect, useRef } from 'react'
import { t } from '@shared/i18n'
import type { AppProxyOverview, ProgramState } from '@shared/tools/app-proxy/schema'
import { subscribePage } from '@/lib/live/page-stream'
import { useNav } from '@/lib/data'
import { notifyEnabled } from '@/lib/notify'
import { toast } from '@/lib/toast'

/** 刚打开面板时收到的第一份里，断了多久以内的还算「刚断」 */
const FRESH = 60_000
const TOAST = 'app-proxy-down'

type States = Record<string, ProgramState>
/** 自己关掉的、没配好的不算：那是用户知道的事 */
const broken = (s?: ProgramState) => s === 'down' || s === 'core'

/** 这一份和上一份比，哪些程序刚断网；都恢复了 back 为 true，提示可以收掉 */
export function programBreaks(prev: States | undefined, o: Pick<AppProxyOverview, 'config' | 'programs'>, now: number) {
  const states: States = {}
  const down: { id: string; name: string; why: string }[] = []
  for (const a of o.config.programs) {
    const st = o.programs[a.id]
    if (!st) continue
    states[a.id] = st.state
    if (!broken(st.state) || broken(prev?.[a.id])) continue
    if (prev || now - st.since < FRESH) down.push({ id: a.id, name: a.name, why: st.why })
  }
  return { states, down, back: !Object.values(states).some(broken) }
}

/**
 * 名单里的程序断网时提醒：人多半在对话页或别的窗口里，只看到 CLI 报连接失败，不知道是代理断了。
 * 正看着这个工具页时不弹，页面上已经写着；有通知权限且标签页在后台时发系统通知
 */
export function useAppProxyAlerts() {
  const { route, go } = useNav()
  const here = useRef(false)
  here.current = route.page === 'tools' && route.id === 'app-proxy'
  useEffect(() => {
    let prev: States | undefined
    return subscribePage<{ overview: AppProxyOverview }>('app-proxy', ({ overview }) => {
      const { states, down, back } = programBreaks(prev, overview, Date.now())
      prev = states
      if (back) toast.dismiss(TOAST)
      if (!down.length || (here.current && !document.hidden)) return
      const names = down.map((x) => x.name).join('、')
      const text = t('{names} 走不了代理：{why}', { names, why: down[0].why })
      const open = () => go({ page: 'tools', id: 'app-proxy' })
      // 固定 id：断断续续时换掉上一条，不堆一屏
      toast.error(text, { id: TOAST, duration: 15_000, action: { label: t('查看'), onClick: open } })
      if (!notifyEnabled() || !document.hidden) return
      // tag：开着好几个标签页时系统只留一条
      const n = new Notification(t('程序走代理'), { body: text, tag: TOAST })
      n.onclick = () => {
        window.focus()
        open()
      }
    })
  }, [go])
}
