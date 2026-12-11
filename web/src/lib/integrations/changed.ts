// 模块状态：无，只是同一页面里的一个窗口事件名
/**
 * 「账号授权」里某个工具的登录状态变了（登录、退出、重新检测出不同结果）时在本页广播。
 * 用得到登录状态的页面（远程桌面的阿里云服务器下拉）听它重新取一次状态，不轮询；
 * 设置是同一页里的弹窗，所以窗口事件就够了，演示版也一样能用
 */
const EVENT = 'agent-panel:integrations-changed'

export const emitIntegrationsChanged = (ids: string[]) =>
  window.dispatchEvent(new CustomEvent(EVENT, { detail: { ids } }))

/** 订阅：回调拿到状态变了的工具 id；返回取消订阅 */
export function onIntegrationsChanged(fn: (ids: string[]) => void) {
  const h = (e: Event) => fn((e as CustomEvent<{ ids: string[] }>).detail.ids)
  window.addEventListener(EVENT, h)
  return () => window.removeEventListener(EVENT, h)
}
