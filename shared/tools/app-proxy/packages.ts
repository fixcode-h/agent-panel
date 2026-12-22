/**
 * 用到的外部组件：版本、下载地址、官方 SHA256。都在运行时下载、当独立程序调用，不打进面板安装包
 * （mihomo 是 GPL-3.0，ProxiFyre 是 AGPL-3.0，WinpkFilter 再分发要单独授权，ADR 0111）。
 * 升级：改版本号，再把每个包的 SHA256 换成发布页上的值。
 */
import type { BinaryAsset } from '../../integrations.ts'

export const MIHOMO_VERSION = '1.19.35'
export const PROXIFYRE_VERSION = '2.11.0'
export const WINPKFILTER_VERSION = '3.6.2.1'

const mihomo = (file: string, entry: string, sha256: string): BinaryAsset => ({
  urls: [],
  github: `https://github.com/MetaCubeX/mihomo/releases/download/v${MIHOMO_VERSION}/${file}`,
  sha256,
  entry,
})

/**
 * mihomo 的 Windows 包，按「平台-架构」。用 compatible 版：不带后缀的那个要求较新的指令集，老 CPU 起不来。
 * macOS、Linux 的包是 .gz 单文件，要等做那两个系统的接管时再加
 */
// 模块状态：常量，加载后不改
export const MIHOMO_ASSETS: Record<string, BinaryAsset> = {
  'win32-x64': mihomo(
    `mihomo-windows-amd64-compatible-v${MIHOMO_VERSION}.zip`,
    'mihomo-windows-amd64-compatible.exe',
    'ef7dd4dfd66a3c0f89325b6a69a946ca0962f5419c2e35df70d64647cde5dc6a',
  ),
  'win32-arm64': mihomo(
    `mihomo-windows-arm64-v${MIHOMO_VERSION}.zip`,
    'mihomo-windows-arm64.exe',
    '1c97ca17a867bad9a5052cb3a3e2773c7ae6da814acb662c6047549ed7c243d2',
  ),
}

export interface MsiAsset {
  id: 'driver' | 'proxifyre'
  file: string
  github: string
  sha256: string
}

const DRIVER = 'https://github.com/wiresock/ndisapi/releases/download/v3.6.2'
const PFYRE = `https://github.com/wiresock/proxifyre/releases/download/v${PROXIFYRE_VERSION}`
const msi = (id: MsiAsset['id'], base: string, file: string, sha256: string): MsiAsset => ({
  id,
  file,
  github: `${base}/${file}`,
  sha256,
})

/** 接管组件的两个安装包，先装驱动再装 ProxiFyre */
// 模块状态：常量，加载后不改
export const CAPTURE_ASSETS: Record<string, MsiAsset[]> = {
  x64: [
    msi(
      'driver',
      DRIVER,
      `Windows.Packet.Filter.${WINPKFILTER_VERSION}.x64.msi`,
      '9c388c0b7f189f7fa98720bae2caecf7d64f30910838b80b438ecf8956b8502c',
    ),
    msi(
      'proxifyre',
      PFYRE,
      `ProxiFyre-${PROXIFYRE_VERSION}-win-x64.msi`,
      '1253e065d3521f9d2e8d6b5dd886b1445adaa50767c4d869ac53722c92b8228c',
    ),
  ],
  arm64: [
    msi(
      'driver',
      DRIVER,
      `Windows.Packet.Filter.${WINPKFILTER_VERSION}.ARM64.msi`,
      'b13c6832c9e5c0c14948bbf5c17ccbe65dff55c0f6069df01494d97ebd1f3d69',
    ),
    msi(
      'proxifyre',
      PFYRE,
      `ProxiFyre-${PROXIFYRE_VERSION}-win-arm64.msi`,
      '1910c82f66c644a28ab2427de64f8add40b6f6604a1f59f968d9bef404f55c15',
    ),
  ],
}
