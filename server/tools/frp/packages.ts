/**
 * frp 程序包：本机先下好（走「设置 · 网络与代理 · GitHub 下载来源」，卡住换源），核对官方 SHA256，
 * 解出 frpc / frps 放数据目录 frp/bin/<版本>/。frps 部署时从这里 SFTP 上传，服务器不用出网。
 */
import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { chmod, copyFile, mkdir, readdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { t } from '../../../shared/i18n.ts'
import { FRP_SHA256, FRP_VERSION, frpAsset } from '../../../shared/tools/frp/config.ts'
import type { FrpPackage } from '../../../shared/tools/frp/schema.ts'
import { downloadCandidates } from '../../../shared/tools/gh-download.ts'
import { fetchPackage } from '../../update/fetch-package.ts'
import { netFetchDirect } from '../../net.ts'
import { getSettings } from '../../settings.ts'
import { capture } from '../../exec/process.ts'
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

async function sha256File(file: string) {
  const h = createHash('sha256')
  await pipeline(createReadStream(file), h)
  return h.digest('hex')
}

export interface FetchHooks {
  onPercent: (n: number) => void
  onSource: (label: string) => void
  signal?: AbortSignal
}

/** 确保本机有这个程序：有就直接返回路径，没有就下载、校验、解出来 */
export async function ensureBinary(name: 'frpc' | 'frps', os: string, arch: string, h: FetchHooks) {
  const a = frpAsset(os, arch)
  if (!a) throw new Error(t('不支持这个系统：{os} {arch}', { os, arch }))
  const to = binPath(name, os, arch)
  if (existsSync(to)) return to
  await mkdir(BIN_DIR, { recursive: true })
  const archive = path.join(BIN_DIR, a.name)
  const settings = await getSettings().catch(() => undefined)
  const sources = downloadCandidates(a.url, settings?.githubSources ?? [])
    .filter((s) => s.enabled)
    .map((s) => ({ label: s.label, url: s.url, headers: s.headers }))
  if (!sources.length) sources.push({ label: t('原地址'), url: a.url, headers: undefined })
  let total = 0
  let got = 0
  if (!existsSync(archive) || (await sha256File(archive)) !== FRP_SHA256[a.name])
    await fetchPackage(sources, archive, a.url, {
      fetch: (url, init) =>
        netFetchDirect(url, {
          ...init,
          signal: h.signal && init?.signal ? AbortSignal.any([init.signal, h.signal]) : (init?.signal ?? h.signal),
        }),
      onSource: (label) => {
        got = 0
        h.onSource(label)
      },
      onFail: () => {},
      onBytes: (n) => {
        got += n
        h.onPercent(total ? Math.min(100, Math.round((got / total) * 100)) : -1)
      },
      onTotal: (n) => (total = n),
      failText: (all) =>
        t(
          '下载 frp {version} 失败，试过的来源都不行：{list}。可以在「设置 · 网络与代理 · GitHub 下载来源」里加镜像。',
          {
            version: FRP_VERSION,
            list: all,
          },
        ),
    })
  const want = FRP_SHA256[a.name]
  const sum = await sha256File(archive)
  if (!want || sum !== want) {
    await rm(archive, { force: true })
    throw new Error(
      t('下载的 {name} 校验不通过（SHA256 {got}），已删除。可能被网络或镜像篡改，请换个来源再试。', {
        name: a.name,
        got: sum,
      }),
    )
  }
  const work = path.join(BIN_DIR, `.x-${a.platform}`)
  await rm(work, { recursive: true, force: true })
  await mkdir(work, { recursive: true })
  try {
    // Windows 10 起自带的 tar 也能解 zip
    const r = await capture('tar', ['-xf', archive, '-C', work], work, process.env, 120_000)
    if (r.code !== 0)
      throw new Error(t('解压 {name} 失败：{log}', { name: a.name, log: r.stderr || r.spawnError || '' }))
    // 一个包里同时有 frpc 和 frps：两个都留下，省得再下一次
    const inner = path.join(work, a.dir)
    const files = await readdir(inner).catch(() => [] as string[])
    const ext = a.name.endsWith('.zip') ? '.exe' : ''
    for (const n of ['frpc', 'frps'] as const) {
      if (!files.includes(n + ext)) continue
      const dest = binPath(n, os, arch)
      await copyFile(path.join(inner, n + ext), dest)
      if (!ext) await chmod(dest, 0o755)
    }
    if (!existsSync(to)) throw new Error(t('frp 安装包里没有 {name}', { name: name + ext }))
  } finally {
    await rm(work, { recursive: true, force: true })
  }
  await rm(archive, { force: true })
  return to
}
