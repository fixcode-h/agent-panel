/** 接管组件 ProxiFyre 的配置（app-config.json），以及防火墙兜底用的程序名单 */
import type { AppProxyConfig } from './schema.ts'

const VERSION_DIR = /^(app-|v)?\d+(\.\d+){1,4}([-+_][\w.]+)?$/i
/** 应用商店的程序：名字_版本_架构__发布者 */
const STORE_DIR = /^([\w.-]+)_\d+(?:\.\d+){3}_\w+_[\w.-]*_([a-z0-9]{13})$/i
/** 紧跟在版本号后面、一串十六进制的文件夹：Claude 桌面版把 Claude Code 放在 2.1.354\3c0bcad9fa80 里，每次更新两层都变 */
const HASH_DIR = /^[0-9a-f]{8,64}$/i

/**
 * 按路径认程序，不按文件名：面板自己和很多工具都是 node.exe，按名字会把不相干的也接管。
 * 路径里带版本号的文件夹（Discord\app-1.0.9\Discord.exe）和它下面的校验值文件夹换成 *，程序自己更新后还认得；
 * ProxiFyre 里带 * 的要写全路径（一个 * 只管一层），不带的按「路径里包含」匹配，全路径两样都满足
 */
export function matchPath(exe: string) {
  const parts = exe.replaceAll('/', '\\').split('\\')
  let version = false
  return parts
    .map((p, i) => {
      if (i === 0 || i === parts.length - 1) return p
      const store = STORE_DIR.exec(p)
      const any = VERSION_DIR.test(p) || (version && HASH_DIR.test(p))
      version = VERSION_DIR.test(p)
      return store ? `${store[1]}_*_${store[2]}` : any ? '*' : p
    })
    .join('\\')
}

/** 名单里的这个程序管不管得到那个文件：和 ProxiFyre 的认法一样，* 不跨文件夹、不分大小写 */
export function coversExe(program: string, exe: string) {
  const re = matchPath(program)
    .split('*')
    .map((s) => s.replace(/[\\^$.+?()[\]{}|]/g, '\\$&'))
    .join('[^\\\\]*')
  return new RegExp(`^${re}$`, 'i').test(exe.replaceAll('/', '\\'))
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
      // 两样都写上：不写的那样它会直接放出去。哪些程序的 UDP 真的放过来由兜底服务定（udp.ts）
      supportedProtocols: ['TCP', 'UDP'],
    })),
    // 内核自己不能被接管：从名单里的程序（终端、编辑器）启动面板时，它是子程序，会绕成一圈
    excludes: exclude,
  }
}
