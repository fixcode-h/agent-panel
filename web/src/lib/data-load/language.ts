import { useEffect, useRef } from 'react'
import type { Settings } from '@shared/schema'
import type { SettingsPatch } from '@shared/setting-fields/patch'
import { getLang, isLangAuto, t } from '@shared/i18n'
import { local } from '@/lib/prefs'
import { toast } from '@/lib/toast'

/** 这个页面加载时用的语言设置（文案在加载时就定了，shared/i18n.ts 读的是同一个键） */
const loadedLang = local.get('lang') ?? 'auto'

/** 记在浏览器里（页面加载时就要用），返回这个页面要不要重新加载才换得过来 */
function remember(setting: string) {
  if ((local.get('lang') ?? 'auto') !== setting) local.set('lang', setting)
  // 和加载时用的比，不和浏览器里记的比：同一个浏览器的另一个页面可能已经先记上了新的，这个页面还是旧文案。
  // 浏览器不让存时不重新加载：加载出来还是原来的语言，会没完没了
  return setting !== loadedLang && local.get('lang') === setting
}

/** 换语言：重新加载让所有文案换掉 */
export function switchLang(setting: string) {
  if (remember(setting)) location.reload()
}

const NOTICE = 'lang-changed'

/** 跟着设置里的语言走，并把浏览器识别出的语言回报给服务端 */
export function useLangSync(settings: Settings | null, patchSettings: (p: SettingsPatch) => Promise<Settings>) {
  const language = settings?.language
  const opened = useRef(false)
  useEffect(() => {
    if (!settings || !language) return
    // 刚打开就发现和设置里的不一样（在别的浏览器里改过）：还没有在填的东西，直接换
    if (!opened.current) switchLang(language)
    // 开着的时候在别处改了（另一个标签页、Agent）：不自己重新加载，没保存的弹窗、填到一半的表单会跟着没掉。
    // 设置页里自己改的那一次由设置页马上重新加载，看不到这条提示
    else if (remember(language))
      toast.info(t('界面语言改了，重新加载后这个页面换成新的语言'), {
        id: NOTICE,
        // 不一直留着：它会盖住弹窗右下角的「确认」。没点也不要紧，下次打开页面就是新的语言
        duration: 15_000,
        // 弹窗开着时 Radix 关掉了外面的鼠标事件，这条提示多半正是那时候出现的，得点得到
        className: 'pointer-events-auto',
        action: { label: t('重新加载'), onClick: () => location.reload() },
      })
    else toast.dismiss(NOTICE)
    opened.current = true
    // 「自动」：把这个浏览器识别出的语言告诉服务端，交给 Agent 的回复语言、服务端文案都按它走；
    // 不报的话服务端只能按系统 locale 猜（和浏览器可能不一样），以前干脆让 Agent 「跟随用户消息」，思考常是英文
    if (language === 'auto' && isLangAuto() && settings.browserLang !== getLang())
      void patchSettings({ browserLang: getLang() }).catch(() => {})
    // 只在语言设置变化时做：browserLang 变了也报的话，两种语言的浏览器同时开着会互相改来改去
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [language])
}
