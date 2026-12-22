/**
 * 小工具「百度网盘下载」用的百度官方命令行 bdpan（github.com/baidu-netdisk/bdpan-storage，Apache-2.0）：
 * 安装器版本、下载地址和官方 SHA256（取自它的 install.sh），以及版本比较。
 * 升级安装器时版本号和五个校验值要一起换。
 */

export const BDPAN_INSTALLER_VERSION = '3.8.4'
/** 官方安装脚本要求装好的命令行不低于这一版：新的授权流程（--auth-flow cli）从它开始有 */
export const BDPAN_MIN_VERSION = '3.9.0'
/** 登录时照官方 login.sh 带上的 Skill 名和版本：命令行按它判断授权流程兼不兼容 */
export const BDPAN_SKILL = { name: 'baidu-drive', version: 'v1.7.8' }

export const BDPAN_HOME = 'https://github.com/baidu-netdisk/bdpan-storage'
const CDN = `https://issuecdn.baidupcs.com/issue/netdisk/ai-bdpan/installer/${BDPAN_INSTALLER_VERSION}`

// 模块状态：常量，加载后不改
const SHA256: Record<string, string> = {
  'darwin-amd64': 'cc6b10d4afea9baad77c68dadea6b9e4ecd7f8815cf364ebe6be0e51648e4623',
  'darwin-arm64': 'a0c395a83f9abc8f1423c30b21dfae73819376f7b1822d3bd4d3de62392c4c0c',
  'linux-amd64': '02050e9a5ed5c5ddc314bf920c103238a669366a130e3bd43a125d83fdd00548',
  'linux-arm64': 'abb39a1f7dc0bf44883bbb30b057e6e65c5db64ffdce7c2ae92dea60a136362a',
  'windows-amd64': '194f5174bbb3d9260cc5b7d465c4f98d6b9279e028db136dc1e57cc3bc1f49a0',
}

export interface BdpanInstaller {
  name: string
  url: string
  sha256: string
}

/** 这台电脑用哪个安装器（Node 的 process.platform / process.arch）；官方没有出的系统返回 null */
export function bdpanInstaller(platform: string, arch: string): BdpanInstaller | null {
  const os = platform === 'win32' ? 'windows' : platform
  const cpu = arch === 'x64' ? 'amd64' : arch
  // Windows ARM 能跑 x64 程序，官方也只出了 amd64
  const key = os === 'windows' && cpu === 'arm64' ? 'windows-amd64' : `${os}-${cpu}`
  const sha256 = SHA256[key]
  if (!sha256) return null
  const name = `bdpan-installer-${key}${os === 'windows' ? '.exe' : ''}`
  return { name, url: `${CDN}/${name}`, sha256 }
}

/** 从 `bdpan version` 的输出里认版本号；认不出返回空串 */
export const parseBdpanVersion = (out: string) => out.match(/\bv?(\d+\.\d+\.\d+)\b/)?.[1] ?? ''

/** a 比 b 低：按「主.次.修订」逐段比数字 */
export function versionBelow(a: string, b: string) {
  const x = a.split('.').map(Number)
  const y = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    const d = (x[i] || 0) - (y[i] || 0)
    if (d) return d < 0
  }
  return false
}
