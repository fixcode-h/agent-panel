/**
 * 下载一个有官方校验值的程序包、核对 SHA256、解出里面的可执行文件放到指定位置。
 * 账号授权的「一键安装」在没有包管理器（winget / brew）时用它（例如阿里云 CLI），以后别的工具要面板自己下也走这里。
 * 来源按顺序试：官方直链（国内 CDN）在前，GitHub Release 按「设置 · 网络与代理 · GitHub 下载来源」展开镜像在后，卡住换下一个
 */
import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { chmod, copyFile, mkdir, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { t } from '../../shared/i18n.ts'
import type { BinaryAsset } from '../../shared/integrations.ts'
import { downloadCandidates } from '../../shared/tools/gh-download.ts'
import { capture } from '../exec/process.ts'
import { netFetchDirect } from '../net.ts'
import { getSettings } from '../settings.ts'
import { fetchPackage, type PackageSource } from './fetch-package.ts'

export interface FetchBinaryHooks {
  /** 0–100；-1 表示不知道总大小 */
  onPercent: (n: number) => void
  /** 换到哪个来源了 */
  onSource: (label: string) => void
  signal?: AbortSignal
}

async function sha256File(file: string) {
  const h = createHash('sha256')
  await pipeline(createReadStream(file), h)
  return h.digest('hex')
}

/** 这个包能从哪些地方取：直链在前，GitHub 地址按下载来源设置展开（关掉的来源不用） */
export async function binarySources(a: Pick<BinaryAsset, 'urls' | 'github'>): Promise<PackageSource[]> {
  const out: PackageSource[] = a.urls.map((u) => ({ label: new URL(u).host, url: u }))
  if (a.github) {
    const settings = await getSettings().catch(() => undefined)
    for (const c of downloadCandidates(a.github, settings?.githubSources ?? []))
      if (c.enabled && !out.some((x) => x.url === c.url)) out.push({ label: c.label, url: c.url, headers: c.headers })
  }
  return out
}

/** 下载到 file 并核对 SHA256：已经下好、对得上的不重下，对不上的删掉报错。单个文件的安装器（bdpan）直接用它 */
export async function fetchVerified(
  a: Pick<BinaryAsset, 'urls' | 'github' | 'sha256'>,
  file: string,
  h: FetchBinaryHooks,
) {
  await mkdir(path.dirname(file), { recursive: true })
  const name = path.basename(new URL(a.urls[0] ?? a.github ?? 'https://x/pkg').pathname)
  let total = 0
  let got = 0
  if (!existsSync(file) || (await sha256File(file)) !== a.sha256)
    await fetchPackage(await binarySources(a), file, file, {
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
        t('下载 {name} 失败，试过的来源都不行：{list}。可以在「设置 · 网络与代理 · GitHub 下载来源」里加镜像。', {
          name,
          list: all,
        }),
    })
  const sum = await sha256File(file)
  if (sum !== a.sha256) {
    await rm(file, { force: true })
    throw new Error(
      t('下载的 {name} 校验不通过（SHA256 {got}），已删除。可能被网络或镜像篡改，请换个来源再试。', { name, got: sum }),
    )
  }
}

/** 下载、核对、解出 a.entry 放到 dest；dest 已经存在时直接覆盖（调用方决定要不要重下） */
export async function fetchBinary(a: BinaryAsset, dest: string, h: FetchBinaryHooks) {
  const dir = path.dirname(dest)
  const name = path.basename(new URL(a.urls[0] ?? a.github ?? 'https://x/pkg').pathname)
  const archive = path.join(dir, `.${name}`)
  await fetchVerified(a, archive, h)
  const work = path.join(dir, `.x-${path.basename(dest)}`)
  await rm(work, { recursive: true, force: true })
  await mkdir(work, { recursive: true })
  try {
    // Windows 10 起自带的 tar 也能解 zip
    const r = await capture('tar', ['-xf', archive, '-C', work], work, process.env, 300_000)
    if (r.code !== 0) throw new Error(t('解压 {name} 失败：{log}', { name, log: r.stderr || r.spawnError || '' }))
    const inner = path.join(work, a.entry)
    if (!existsSync(inner)) throw new Error(t('{name} 里没有 {entry}', { name, entry: a.entry }))
    // 先放到旁边再改名：换掉旧版本时不会留下半个文件
    await copyFile(inner, `${dest}.new`)
    if (process.platform !== 'win32') await chmod(`${dest}.new`, 0o755)
    await rename(`${dest}.new`, dest)
  } finally {
    await rm(work, { recursive: true, force: true })
  }
  await rm(archive, { force: true })
}
