/** 订阅的响应头：用量、机场名。节点本身交给内核读，它认得 Clash 和 v2ray 两种内容 */
import type { SubUsage } from '../../../shared/tools/app-proxy/schema.ts'

/** `upload=1; download=2; total=3; expire=1700000000`；没给或不成形返回 null */
export function parseUsage(header: string | null): SubUsage | null {
  if (!header) return null
  const of = (k: string) => Number(new RegExp(`(?:^|[;\\s])${k}=(\\d+)`, 'i').exec(header)?.[1] ?? 0)
  const total = of('total')
  const used = of('upload') + of('download')
  return total || used ? { used, total, expire: of('expire') * 1000 } : null
}

/** 机场名：profile-title（可能是 base64:…），没有时用文件名 */
export function subTitle(title: string | null, disposition: string | null) {
  if (title) {
    const b = /^base64:(.+)$/i.exec(title.trim())
    if (!b) return title.trim().slice(0, 60)
    try {
      return Buffer.from(b[1]!, 'base64').toString('utf8').trim().slice(0, 60)
    } catch {
      // 不是合法的 base64：换下一个来源
    }
  }
  const star = /filename\*=(?:utf-8'')?([^;]+)/i.exec(disposition ?? '')?.[1]
  const plain = /filename="?([^";]+)"?/i.exec(disposition ?? '')?.[1]
  try {
    return (star ? decodeURIComponent(star) : (plain ?? ''))
      .trim()
      .replace(/\.(ya?ml|txt|json)$/i, '')
      .slice(0, 60)
  } catch {
    // 文件名的编码不对：不用它
    return ''
  }
}
