/**
 * 面板自己下载 CLI 的原生版（CliSpec.native.release）：
 * 官方安装脚本（install.ps1 关掉了进度、install.sh 也几乎不输出）下几百 MB 时界面上只有「等待输出…」，
 * 连不上官方地址时还会一直挂着。这里按官方脚本同样的步骤（取版本 → 清单 → 下载 → SHA256 校验 → 运行 setup）
 * 自己做：下载经面板的代理和自动换代理（netFetch）、断点续传、卡住超时（downloadFile），每一步都写日志和进度，
 * 能随时取消。取版本、清单或下载失败时抛 ReleaseUnreachable，调用方退回 npm 安装。
 */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { chmod, rm } from 'node:fs/promises'
import { cpus, homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { t } from '../../shared/i18n.ts'
import { formatBytes } from '../../shared/memory.ts'
import { downloadFile, removeDownload, type NetFetch } from '../download.ts'
import { netFetch, netReason } from '../net.ts'
import { runProcess, type ProcessResult } from '../exec/process.ts'

export interface ReleaseSpec {
  base: string
  setup: string[]
}

export interface ReleaseCtx {
  signal: AbortSignal
  env: NodeJS.ProcessEnv
  log: (line: string) => void
  /** 原始输出块（setup 进程的 stderr） */
  raw: (text: string) => void
  progress: (p: { phase: string; done?: number; total?: number }) => void
  /** setup 进程的总时限 */
  timeoutMs: number
  fetch?: NetFetch
}

/** 官方地址连不上（取版本、清单、下载、校验失败）：调用方退回 npm 安装 */
export class ReleaseUnreachable extends Error {}

/** 取版本、清单这类小请求等多久：连不上时交给 netFetch 换代理，不能一直挂着 */
const SMALL_TIMEOUT_MS = 15_000

/** 本机对应官方清单里的哪个平台（和 install.sh / install.ps1 的判断一致） */
export function releasePlatform(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  o: { rosetta?: boolean; musl?: boolean } = {},
) {
  const a = arch === 'arm64' ? 'arm64' : 'x64'
  if (platform === 'win32') return `win32-${a}`
  if (platform === 'darwin') return `darwin-${o.rosetta ? 'arm64' : a}`
  return `linux-${a}${o.musl ? '-musl' : ''}`
}

function hostPlatform() {
  // Rosetta 下的 x64 Node 跑在 Apple 芯片上：官方脚本这时装 arm64 版
  const rosetta = process.platform === 'darwin' && process.arch === 'x64' && /Apple/i.test(cpus()[0]?.model ?? '')
  // glibc 版本号取不到就是 musl（Alpine 这类）
  const header = (process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined)?.header
  const musl = process.platform === 'linux' && !header?.glibcVersionRuntime
  return releasePlatform(process.platform, process.arch, { rosetta, musl })
}

async function getText(url: string, ctx: ReleaseCtx) {
  const res = await (ctx.fetch ?? netFetch)(url, { signal: ctx.signal, timeoutMs: SMALL_TIMEOUT_MS })
  if (!res.ok) throw new Error(t('{url} 返回 {status}', { url, status: String(res.status) }))
  return res.text()
}

async function sha256(file: string, signal: AbortSignal) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file, { signal })) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

/** 取版本、读清单、下载并校验；返回下载好的可执行文件 */
async function fetchBinary(spec: ReleaseSpec, ctx: ReleaseCtx) {
  const base = spec.base.replace(/\/+$/, '')
  ctx.progress({ phase: t('查询最新版本') })
  ctx.log(t('查询最新版本：{url}', { url: `${base}/latest` }))
  const version = (await getText(`${base}/latest`, ctx)).trim()
  // 地区不支持时可能返回一个网页而不是版本号
  if (!/^\d+\.\d+\.\d+/.test(version))
    throw new Error(t('没有拿到版本号（返回的不是版本号，可能是这个地区访问不了官方下载地址）'))
  ctx.log(t('最新版本 {version}', { version }))

  ctx.progress({ phase: t('读取版本清单') })
  const platform = hostPlatform()
  const manifest = JSON.parse(await getText(`${base}/${version}/manifest.json`, ctx)) as {
    platforms?: Record<string, { binary?: string; checksum?: string; size?: number }>
  }
  const entry = manifest.platforms?.[platform]
  if (!entry?.checksum || !entry.binary) throw new Error(t('版本清单里没有这个平台：{platform}', { platform }))

  const url = `${base}/${version}/${platform}/${entry.binary}`
  // 放系统临时目录、文件名带版本：中途失败再点安装时接着下（downloadFile 断点续传）
  const file = path.join(tmpdir(), 'agent-panel-cli', `${version}-${platform}-${entry.binary}`)
  const total = entry.size ?? 0
  ctx.log(t('下载 {url}（{size}）', { url, size: total ? formatBytes(total) : t('大小未知') }))
  let done = 0
  let shown = -1
  const phase = t('下载 {version}', { version })
  ctx.progress({ phase, done: 0, total })
  await downloadFile(url, file, {
    signal: ctx.signal,
    fetch: ctx.fetch,
    onTotal: (n) => {
      if (!total) ctx.progress({ phase, done, total: n })
    },
    onBytes: (n) => {
      done += n
      const all = total || done
      ctx.progress({ phase, done, total: total || undefined })
      // 日志里每 10% 记一行：进度条之外，复制输出时也看得出下到哪里卡住
      const step = Math.floor((done / all) * 10)
      if (total && step !== shown && step < 10) {
        shown = step
        ctx.log(t('已下载 {done} / {total}', { done: formatBytes(done), total: formatBytes(total) }))
      }
    },
  })
  ctx.log(t('下载完成，校验 SHA256…'))
  ctx.progress({ phase: t('校验文件'), done: total, total })
  const actual = await sha256(file, ctx.signal)
  if (actual !== entry.checksum.toLowerCase()) {
    await rm(file, { force: true })
    throw new Error(t('文件校验没通过（SHA256 对不上），已删除，请重试'))
  }
  if (process.platform !== 'win32') await chmod(file, 0o755)
  return { file, version }
}

/**
 * 下载原生版并运行它的 setup（Claude Code 的 `claude install`）。
 * 下载阶段失败抛 ReleaseUnreachable；setup 阶段返回进程结果，由调用方按退出码判断
 */
export async function installRelease(spec: ReleaseSpec, ctx: ReleaseCtx): Promise<ProcessResult> {
  let got: { file: string; version: string }
  try {
    got = await fetchBinary(spec, ctx)
  } catch (e) {
    if (ctx.signal.aborted) throw e
    throw new ReleaseUnreachable(netReason(e), { cause: e })
  }
  ctx.progress({ phase: t('运行安装') })
  ctx.log(`$ ${path.basename(got.file)} ${spec.setup.join(' ')}`)
  try {
    return await runProcess({
      command: got.file,
      args: spec.setup,
      cwd: homedir(),
      env: ctx.env,
      signal: ctx.signal,
      timeoutMs: ctx.timeoutMs,
      onLine: ctx.log,
      onStderr: ctx.raw,
    })
  } finally {
    // 装好后可执行文件已经拷到 CLI 自己的目录，下载的这份删掉（几百 MB）；Windows 上可能还占着，删不掉不报错
    await removeDownload(got.file).catch(() => {})
    await rm(got.file, { force: true }).catch(() => {})
  }
}
