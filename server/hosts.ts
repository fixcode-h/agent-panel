/** 本机访问用的主机名 */
export const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']) // 模块状态：常量，加载后不改

/** 去掉端口；IPv6 只留方括号里的部分，没有方括号的裸地址原样返回 */
export const hostOf = (h: string) => {
  const s = h.trim().toLowerCase()
  if (s.startsWith('[')) return s.slice(0, s.indexOf(']') + 1)
  if ((s.match(/:/g) ?? []).length > 1) return s
  return s.split(':')[0]
}

export const isLocalHost = (h: string) => LOCAL_HOSTS.has(hostOf(h))

/**
 * 请求带的 Origin 能不能放行：面板只给本机用，只认本机页面
 */
export function originAllowed(origin: string) {
  try {
    return isLocalHost(new URL(origin).hostname)
  } catch {
    return false
  }
}
