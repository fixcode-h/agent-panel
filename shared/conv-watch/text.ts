/**
 * 对话之间的等待的说法（ADR 0099）：界面用 t()，给 Agent 的话固定中文（提示词不翻译，用 inLang('zh') 取）
 */
import { t } from '../i18n.ts'
import type { ConvWait } from './schema.ts'

/** 条件的说法：「合回」「说完这一轮」 */
export function condLabel(id: string, step = ''): string {
  switch (id) {
    case 'done':
      return t('完成')
    case 'merged':
      return t('合回')
    case 'wrapup':
      return t('请求收尾')
    case 'turn_end':
      return t('说完这一轮')
    case 'idle':
      return t('停下来')
    case 'needs':
      return t('等你处理')
    case 'failed':
      return t('失败')
    case 'step':
      return t('计划「{step}」完成', { step })
    case 'report':
      return t('交下一封汇报')
    default:
      return id
  }
}

/** 一条等待的一句话：「等「接口改名」合回」「等「A」「B」都完成」 */
export function waitTitle(w: Pick<ConvWait, 'targets' | 'until' | 'mode' | 'step'>): string {
  const who = w.targets.map((x) => `「${x.title || x.id}」`).join(w.mode === 'any' ? t('或') : '')
  const what = w.until.map((c) => condLabel(c, w.step)).join(w.mode === 'any' ? t('或') : t('并且'))
  if (w.targets.length > 1)
    return w.mode === 'any' ? t('等{who}其中一个{what}', { who, what }) : t('等{who}都{what}', { who, what })
  return t('等{who}{what}', { who, what })
}

/** 已经等了多久：「26 分钟」「2 小时 5 分钟」 */
export function waitedFor(since: string, now = Date.now()): string {
  const min = Math.max(0, Math.round((now - new Date(since).getTime()) / 60_000))
  if (min < 1) return t('不到 1 分钟')
  if (min < 60) return t('{n} 分钟', { n: min })
  const h = Math.floor(min / 60)
  const m = min % 60
  return m ? t('{h} 小时 {m} 分钟', { h, m }) : t('{h} 小时', { h })
}
