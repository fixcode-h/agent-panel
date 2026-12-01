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
  /** 测试用：多久没数据算卡住，默认 STALL_MS */
  stallMs?: number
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

/** 多久一点数据都没收到就放弃这条路、改用 npm（downloadFile 自己每片 45 秒算卡住后还会重试几次，整体可能拖几分钟） */
export const STALL_MS = 60_000
/** 下载中隔多久在日志里记一行进度和速度：没有输出时看不出是在下还是卡住了 */
const REPORT_MS = 10_000

/**
 * 下载并盯着进度：每 10 秒记一行已下载、速度；连续 STALL_MS 没收到数据就停掉、报错（调用方改用 npm）。
 * 断点续传时 downloadFile 会先把已有的部分报一次，进度条从已有的地方开始
 */
async function downloadWatched(url: string, file: string, total: number, phase: string, ctx: ReleaseCtx) {
  const stallMs = ctx.stallMs ?? STALL_MS
  const ac = new AbortController()
  const onAbort = () => ac.abort()
  ctx.signal.addEventListener('abort', onAbort, { once: true })
  let done = 0
  let first = true
  let lastAt = Date.now()
  let reported = { at: Date.now(), done: 0 }
  let stalled = false
  const size = (n: number) => (total ? `${formatBytes(n)} / ${formatBytes(total)}` : formatBytes(n))
  const timer = setInterval(() => {
    const now = Date.now()
    if (now - lastAt >= stallMs) {
      stalled = true
      ac.abort()
      return
    }
    if (now - reported.at < REPORT_MS) return
    const speed = ((done - reported.done) / (now - reported.at)) * 1000
    ctx.log(
      speed > 0
        ? t('已下载 {size}，{speed}/s', { size: size(done), speed: formatBytes(speed) })
        : t('已下载 {size}，{seconds} 秒没有收到数据（{limit} 秒没有数据会改用 npm 安装）', {
            size: size(done),
            seconds: String(Math.round((now - lastAt) / 1000)),
            limit: String(stallMs / 1000),
          }),
    )
    reported = { at: now, done }
  }, 1000)
  try {
    await downloadFile(url, file, {
      signal: ac.signal,
      fetch: ctx.fetch,
      onTotal: (n) => {
        if (!total) ctx.progress({ phase, done, total: n })
      },
      onBytes: (n) => {
        done += n
        if (n > 0) lastAt = Date.now()
        // 第一次报的可能是上次没下完的部分（断点续传）
        if (first && done > 1024 * 1024) ctx.log(t('接着上次的下载：已有 {size}', { size: formatBytes(done) }))
        if (first) reported = { at: Date.now(), done }
        first = false
        ctx.progress({ phase, done, total: total || undefined })
      },
    })
  } catch (e) {
    if (stalled)
      throw new Error(t('{seconds} 秒没有收到数据，下载卡住了', { seconds: String(stallMs / 1000) }), { cause: e })
    throw e
  } finally {
    clearInterval(timer)
    ctx.signal.removeEventListener('abort', onAbort)
  }
}

/** 取版本、读清单、下载并校验；返回下载好的可执行文件 */
async function fetchBinary(spec: ReleaseSpec, ctx: ReleaseCtx) {
  const base = spec.base.replace(/\/+$/, '')
  // done: 0 而不是不带进度：开始下载前进度条是空的，不显示「不确定进度」那一截（用户 2026-12-01 反馈一打开就不是 0）
  ctx.progress({ phase: t('查询最新版本'), done: 0 })
  ctx.log(t('查询最新版本：{url}', { url: `${base}/latest` }))
  const version = (await getText(`${base}/latest`, ctx)).trim()
  // 地区不支持时可能返回一个网页而不是版本号
  if (!/^\d+\.\d+\.\d+/.test(version))
    throw new Error(t('没有拿到版本号（返回的不是版本号，可能是这个地区访问不了官方下载地址）'))
  ctx.log(t('最新版本 {version}', { version }))

  ctx.progress({ phase: t('读取版本清单'), done: 0 })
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
  const phase = t('下载 {version}', { version })
  ctx.progress({ phase, done: 0, total })
  await downloadWatched(url, file, total, phase, ctx)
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
