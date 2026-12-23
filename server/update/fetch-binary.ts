/**
 * 下载一个有官方校验值的程序包、核对 SHA256、解出里面的可执行文件放到指定位置。
 * 账号授权的「一键安装」在没有包管理器（winget / brew）时用它（例如阿里云 CLI），以后别的工具要面板自己下也走这里。
 * 来源按顺序试：官方直链（国内 CDN）在前，GitHub Release 按「设置 · 网络与代理 · GitHub 下载来源」展开镜像在后，卡住换下一个。
 * 同一个包几处同时要（点了「下载」又点「启动」）时只下一次，进度大家都收得到；一处取消只是它自己不等了
 */
import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { chmod, copyFile, mkdir, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { t } from '../../shared/i18n.ts'
import type { BinaryAsset } from '../../shared/integrations.ts'
import { downloadCandidates } from '../../shared/tools/gh-download.ts'
import { retryBusy } from '../disk/busy-retry.ts'
import { abortError, abortable } from '../exec/abortable.ts'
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

interface Sharing {
  /** 等着的各处；一处都不剩时才真的停下载 */
  waiting: Set<FetchBinaryHooks>
  stop: AbortController
  done: Promise<unknown>
  /** 后来的先补上现在的来源和进度 */
  source: string
  percent: number
}
// 模块状态：会话，正在下的包，键是要写的文件；下完、停了就去掉
const sharing = new Map<string, Sharing>()

/** 有人正在做同一件事就一起等，不再起一份：两份同时写同一个压缩包和解压目录会互相弄坏 */
async function shared<T>(key: string, h: FetchBinaryHooks, work: (h: FetchBinaryHooks) => Promise<T>): Promise<T> {
  let s = sharing.get(key)
  // 上一批都取消了、正在收尾：等它收完再重新开始
  while (s?.stop.signal.aborted) {
    await s.done.catch(() => {})
    s = sharing.get(key)
  }
  if (h.signal?.aborted) throw abortError(h.signal)
  if (s) {
    if (s.source) h.onSource(s.source)
    h.onPercent(s.percent)
    s.waiting.add(h)
  } else {
    const it: Sharing = {
      waiting: new Set([h]),
      stop: new AbortController(),
      done: Promise.resolve(),
      source: '',
      percent: -1,
    }
    it.done = work({
      signal: it.stop.signal,
      onSource: (label) => {
        it.source = label
        for (const x of it.waiting) x.onSource(label)
      },
      onPercent: (n) => {
        it.percent = n
        for (const x of it.waiting) x.onPercent(n)
      },
    }).finally(() => sharing.delete(key))
    sharing.set(key, it)
    s = it
  }
  try {
    return await abortable(h.signal, s.done as Promise<T>)
  } finally {
    s.waiting.delete(h)
    if (!s.waiting.size) s.stop.abort()
  }
}

const packageName = (a: Pick<BinaryAsset, 'urls' | 'github'>) =>
  path.basename(new URL(a.urls[0] ?? a.github ?? 'https://x/pkg').pathname)

async function sha256File(file: string) {
  const h = createHash('sha256')
  await pipeline(createReadStream(file), h)
  return h.digest('hex')
}

/** 这个包能从哪些地方取：直链在前，GitHub 地址按下载来源设置展开（关掉的来源不用，全关掉时除外） */
export async function binarySources(a: Pick<BinaryAsset, 'urls' | 'github'>): Promise<PackageSource[]> {
  const out: PackageSource[] = a.urls.map((u) => ({ label: new URL(u).host, url: u }))
  if (a.github) {
    const settings = await getSettings().catch(() => undefined)
    for (const c of downloadCandidates(a.github, settings?.githubSources ?? []))
      if (c.enabled && !out.some((x) => x.url === c.url)) out.push({ label: c.label, url: c.url, headers: c.headers })
    // 来源全关掉了也试一次原地址，不然什么都下不了
    if (!out.length) out.push({ label: t('原地址'), url: a.github })
  }
  return out
}

type Package = Pick<BinaryAsset, 'urls' | 'github' | 'sha256'>

/** 下载到 file 并核对 SHA256：已经下好、对得上的不重下，对不上的删掉报错。单个文件的安装器（bdpan）直接用它 */
export const fetchVerified = (a: Package, file: string, h: FetchBinaryHooks) =>
  shared(file, h, (all) => download(a, file, all))

async function download(a: Package, file: string, h: FetchBinaryHooks) {
  await mkdir(path.dirname(file), { recursive: true })
  const name = packageName(a)
  let total = 0
  let got = 0
  if (!existsSync(file) || (await sha256File(file)) !== a.sha256)
    await fetchPackage(await binarySources(a), file, file, {
      fetch: netFetchDirect,
      signal: h.signal,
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
  const missing = await fetchFiles(a, [{ entry: a.entry, dest }], h)
  if (missing.length) throw new Error(t('{name} 里没有 {entry}', { name: packageName(a), entry: a.entry }))
}

/**
 * 一个包里要几个文件（frp 的 frpc、frps）：下一次，全解出来放好。返回包里没有的那几个 entry，缺了要不要紧由调用方定。
 * 几个 dest 放在同一个目录；同一个包每次要的文件要一样，这样几处同时要时才能共用一次下载
 */
export const fetchFiles = (a: Package, files: { entry: string; dest: string }[], h: FetchBinaryHooks) =>
  shared(files[0].dest, h, async (all) => {
    const dir = path.dirname(files[0].dest)
    const name = packageName(a)
    const archive = path.join(dir, `.${name}`)
    await download(a, archive, all)
    const work = path.join(dir, `.x-${path.basename(files[0].dest)}`)
    await rm(work, { recursive: true, force: true })
    await mkdir(work, { recursive: true })
    const missing: string[] = []
    try {
      // Windows 10 起自带的 tar 也能解 zip
      const r = await capture('tar', ['-xf', archive, '-C', work], work, process.env, 300_000)
      if (r.code !== 0) throw new Error(t('解压 {name} 失败：{log}', { name, log: r.stderr || r.spawnError || '' }))
      for (const { entry, dest } of files) {
        const inner = path.join(work, entry)
        if (!existsSync(inner)) {
          missing.push(entry)
          continue
        }
        // 先放到旁边再改名：换掉旧版本时不会留下半个文件
        await copyFile(inner, `${dest}.new`)
        if (process.platform !== 'win32') await chmod(`${dest}.new`, 0o755)
        // 刚放好的程序常被杀毒软件打开扫一遍（frpc 尤其多），这时改名会报被占用，等一会儿再试
        await retryBusy(() => rename(`${dest}.new`, dest))
      }
    } finally {
      await rm(work, { recursive: true, force: true })
    }
    await rm(archive, { force: true })
    return missing
  })
