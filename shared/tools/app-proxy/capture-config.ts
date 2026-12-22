/** 接管组件 ProxiFyre 的配置（app-config.json），以及防火墙兜底用的程序名单 */
import type { AppProxyConfig } from './schema.ts'

const VERSION_DIR = /^(app-|v)?\d+(\.\d+){1,4}([-+_][\w.]+)?$/i
/** 应用商店的程序：名字_版本_架构__发布者 */
const STORE_DIR = /^([\w.-]+)_\d+(?:\.\d+){3}_\w+_[\w.-]*_([a-z0-9]{13})$/i

/**
 * 按路径认程序，不按文件名：面板自己和很多工具都是 node.exe，按名字会把不相干的也接管。
 * 路径里带版本号的文件夹（Discord\app-1.0.9\Discord.exe）换成 *，程序自己更新后还认得；
 * ProxiFyre 里带 * 的要写全路径，不带的按「路径里包含」匹配，全路径两样都满足
 */
export function matchPath(exe: string) {
  const parts = exe.replaceAll('/', '\\').split('\\')
  return parts
    .map((p, i) => {
      if (i === 0 || i === parts.length - 1) return p
      const store = STORE_DIR.exec(p)
      return store ? `${store[1]}_*_${store[2]}` : VERSION_DIR.test(p) ? '*' : p
    })
    .join('\\')
}

export function buildProxifyreConfig(config: Pick<AppProxyConfig, 'programs'>, exclude: string[]) {
  return {
    logLevel: 'Info',
    // 本机和局域网照常直接连：P4、内网服务不该绕到国外
    bypassLan: true,
    // 名单空着时兜底服务会停掉它，不用占位
    proxies: config.programs.map((p) => ({
      id: `p-${p.id}`,
      appNames: [matchPath(p.exe)],
      includeChildren: p.children,
      socks5ProxyEndpoint: `127.0.0.1:${p.port}`,
      // UDP 也写上：交给内核拒掉；不写的话它可能直接放出去
      supportedProtocols: ['TCP', 'UDP'],
    })),
    // 内核自己不能被接管：从名单里的程序（终端、编辑器）启动面板时，它是子程序，会绕成一圈
    excludes: exclude,
  }
}
