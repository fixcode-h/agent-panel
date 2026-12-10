/**
 * 面板自带的浏览器扩展（extension/）的连接状态（从 shared/design.ts 拆出）：扩展是面板的，现在只做「允许嵌入」；
 * 网页生图 2026-12-10 起在 GPT 生图插件里。
 */

/** 浏览器扩展的连接状态 */
export interface BrowserStatus {
  connected: boolean
  /** 浏览器里装的扩展版本 */
  version: string
  /** 面板自带的扩展版本 */
  latestVersion: string
  extensionDir: string
  /** 本机装了的浏览器，用来打开扩展页面 */
  browsers: { id: string; name: string }[]
}

/** 1.3 起的扩展能按面板的要求自己重新加载（浏览器不会自己重新加载已解压的扩展），更早的只能去扩展页面点刷新 */
export const extensionSelfReload = (version: string) => {
  const [major, minor] = version.split('.').map(Number)
  return major > 1 || (major === 1 && minor >= 3)
}
