/** 下载代理内核和接管组件的安装包：官方地址按「GitHub 下载来源」走镜像，逐个核对 SHA256 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import { t } from '../../../shared/i18n.ts'
import {
  CAPTURE_ASSETS,
  MIHOMO_ASSETS,
  MIHOMO_VERSION,
  type MsiAsset,
} from '../../../shared/tools/app-proxy/packages.ts'
import { fetchBinary, fetchVerified, type FetchBinaryHooks } from '../../update/fetch-binary.ts'
import { APP_PROXY_DIR } from './store.ts'

const BIN_DIR = path.join(APP_PROXY_DIR, 'bin')
/** 测试时指到假内核，也给已经自己装了 mihomo 的 macOS / Linux 用 */
const OWN = process.env.AGENT_PANEL_MIHOMO || ''

export const kernelPath = () =>
  OWN || path.join(BIN_DIR, `mihomo-${MIHOMO_VERSION}${process.platform === 'win32' ? '.exe' : ''}`)
export const kernelReady = () => existsSync(kernelPath())

/** 有就直接用，没有就下载、核对、解出来 */
export async function ensureKernel(h: FetchBinaryHooks): Promise<string> {
  const file = kernelPath()
  if (existsSync(file)) return file
  const asset = MIHOMO_ASSETS[`${process.platform}-${process.arch}`]
  if (OWN || !asset)
    throw new Error(t('这个系统（{os}）还没有能用的代理内核', { os: `${process.platform} ${process.arch}` }))
  await fetchBinary(asset, file, h)
  return file
}

export interface CaptureFile extends MsiAsset {
  path: string
}

/** 接管组件的安装包：装完也留着，卸载和重装时用 */
export async function fetchCaptureFiles(h: (id: MsiAsset['id']) => FetchBinaryHooks): Promise<CaptureFile[]> {
  const list = CAPTURE_ASSETS[process.arch]
  if (!list) throw new Error(t('这个处理器架构（{arch}）没有接管组件', { arch: process.arch }))
  const dir = path.join(APP_PROXY_DIR, 'setup')
  const out: CaptureFile[] = []
  for (const a of list) {
    const file = path.join(dir, a.file)
    await fetchVerified({ urls: [], github: a.github, sha256: a.sha256 }, file, h(a.id))
    out.push({ ...a, path: file })
  }
  return out
}
