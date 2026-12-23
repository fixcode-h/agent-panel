/**
 * frp 程序包：本机先下好（下载、核对、解压走 server/update/fetch-binary.ts），frpc / frps 放数据目录 frp/bin/<版本>/。
 * frps 部署时从这里 SFTP 上传，服务器不用出网。
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import { t } from '../../../shared/i18n.ts'
import { FRP_SHA256, FRP_VERSION, frpAsset } from '../../../shared/tools/frp/config.ts'
import type { FrpPackage } from '../../../shared/tools/frp/schema.ts'
import { fetchFiles, type FetchBinaryHooks } from '../../update/fetch-binary.ts'
import { FRP_DIR } from './store.ts'

export const BIN_DIR = path.join(FRP_DIR, 'bin', FRP_VERSION)

/** 本机某个程序的路径：frpc 按本机平台，frps 按服务器的架构 */
export function binPath(name: 'frpc' | 'frps', os: string, arch: string) {
  const a = frpAsset(os, arch)
  if (!a) return ''
  return path.join(BIN_DIR, `${name}-${a.platform}${a.name.endsWith('.zip') ? '.exe' : ''}`)
}

export const localFrpc = () => binPath('frpc', process.platform, process.arch)

/** 页面上列的两个包：本机的 frpc、服务器的 frps（没部署过时按 amd64 显示） */
export function packageList(serverArch = 'x86_64'): FrpPackage[] {
  const list: FrpPackage[] = []
  const c = frpAsset(process.platform, process.arch)
  const s = frpAsset('linux', serverArch)
  if (c) {
    const p = localFrpc()
    list.push({ name: 'frpc', platform: c.platform, version: FRP_VERSION, ready: existsSync(p), path: p })
  }
  if (s) {
    const p = binPath('frps', 'linux', serverArch)
    list.push({ name: 'frps', platform: s.platform, version: FRP_VERSION, ready: existsSync(p), path: p })
  }
  return list
}

/** 确保本机有这个程序：有就直接返回路径，没有就下载、校验、解出来 */
export async function ensureBinary(name: 'frpc' | 'frps', os: string, arch: string, h: FetchBinaryHooks) {
  const a = frpAsset(os, arch)
  if (!a) throw new Error(t('不支持这个系统：{os} {arch}', { os, arch }))
  const to = binPath(name, os, arch)
  if (existsSync(to)) return to
  const ext = a.name.endsWith('.zip') ? '.exe' : ''
  await fetchFiles(
    { urls: [], github: a.url, sha256: FRP_SHA256[a.name] },
    // 一个包里同时有 frpc 和 frps：两个都留下，省得再下一次
    (['frpc', 'frps'] as const).map((n) => ({ entry: path.join(a.dir, n + ext), dest: binPath(n, os, arch) })),
    h,
  )
  // 只看要的这一个：另一个可能被安全软件删了，不影响这次用
  if (!existsSync(to)) throw new Error(t('frp 安装包里没有 {name}', { name: name + ext }))
  return to
}
