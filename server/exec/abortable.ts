/**
 * 等一件自己停不下来的事（云厂商接口、和别人共用的下载），这边取消了就不再等。
 * 只是不等：那件事会自己跑完，结果没人用；能传 signal 停掉的直接传 signal，不用这个
 */
import { t } from '../../shared/i18n.ts'

export function abortable<T>(signal: AbortSignal | undefined, p: Promise<T>): Promise<T> {
  if (!signal) return p
  // 先不等了，它后来才失败也不算「没人处理的错误」
  p.catch(() => {})
  return new Promise<T>((resolve, reject) => {
    const cancel = () => reject(new Error(t('已取消')))
    if (signal.aborted) return cancel()
    signal.addEventListener('abort', cancel, { once: true })
    p.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel))
  })
}
