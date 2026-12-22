/**
 * 跑一个下载任务：分享先转存到自己网盘的 panel/<任务> 目录，再逐项下到本机。
 *
 * 分两步而不是直接 `download <分享链接>`：转存完先拿到真实大小，才有进度；下载断了重试时不用再转存一次；
 * 「交给百度客户端下载」也只需要前一步。命令行不报下载进度，官方的做法就是看本地文件长了多少，
 * 所以先下到保存目录里的临时文件夹，按它的大小推进度，下完核对大小再挪出来，中途失败不会留半个文件在外面。
 */
import { existsSync } from 'node:fs'
import { mkdir, readdir, rename, rm, stat, statfs } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { t } from '../../../shared/i18n.ts'
import {
  PanCliError,
  isSubmitted,
  openUrlOf,
  readFiles,
  relRemote,
  showRemote,
} from '../../../shared/tools/baidu-pan/output.ts'
import { formatBytes } from '../../../shared/memory.ts'
import type { PanFile, PanJob } from '../../../shared/tools/baidu-pan/schema.ts'
import { freePath } from '../gh-download.ts'
import { bdpan } from './cli.ts'

export interface JobHooks {
  signal: AbortSignal
  /** 状态变了：马上推给页面并存盘 */
  changed: () => Promise<void>
  /** 只是进度变了：合并着推，不存盘 */
  progress: () => void
}

/** 异步转存最多等这么久；间隔从 3 秒逐渐拉长到 20 秒 */
const SAVE_WAIT_MS = Number(process.env.AGENT_PANEL_BDPAN_WAIT_MS) || 15 * 60_000
const STEP_MS = Math.min(3_000, SAVE_WAIT_MS / 4)
/** 算文件夹大小时最多翻这么多个子目录：再多就不算了，进度画成不定的 */
const MAX_DIRS = 200

const keyOf = (f: PanFile) => f.fsid || f.path
export const stageDir = (job: PanJob) => path.join(job.dir, `.bdpan-${job.id}`)

/** Windows 文件名里不许有的字符和控制字符换成 _；结尾的点和空格 Windows 会悄悄去掉，也换掉 */
export function localName(name: string) {
  const s = [...name.replace(/[\\/:*?"<>|]/g, '_')].map((c) => (c.charCodeAt(0) < 32 ? '_' : c)).join('')
  const n = s.replace(/[. ]+$/, (x) => '_'.repeat(x.length)).trim()
  return n || 'download'
}

const listRemote = (dir: string, signal: AbortSignal) => bdpan(['ls', dir], { signal })

/** 转存目录里现在有哪些；目录还没建出来时百度报错，当成空的 */
async function savedItems(job: PanJob, h: JobHooks) {
  try {
    const data = await listRemote(job.remoteDir!, h.signal)
    const items = readFiles(data)
    if (items.length) job.openUrl = openUrlOf(data) || job.openUrl
    return items
  } catch (e) {
    if (h.signal.aborted || (e instanceof PanCliError && e.kind === 'auth')) throw e
    return []
  }
}

/** 选的都到了没有：按名字对，百度改过名的按个数对 */
function arrived(job: PanJob, items: PanFile[]) {
  const names = new Set(items.map((f) => f.name))
  return job.files.every((f) => names.has(f.name)) || items.length >= job.files.length
}

/** 等异步转存做完：连着两次看到的一样才算（文件夹可能先出现、里面还在搬） */
async function waitSaved(job: PanJob, h: JobHooks) {
  const until = Date.now() + SAVE_WAIT_MS
  let last = ''
  for (let gap = STEP_MS; Date.now() < until; gap = Math.min(gap * 1.5, 20_000)) {
    await sleep(gap, undefined, { signal: h.signal })
    const items = await savedItems(job, h)
    if (!arrived(job, items)) continue
    const now = JSON.stringify(items.map((f) => [f.name, f.size]))
    if (now === last) return items
    last = now
  }
  // 清掉记号：再重试时先看一眼目录，还是空的才重新提交
  job.submitted = false
  throw new Error(
    t('百度说转存任务已经提交，但等了 {n} 分钟还没看到文件。过一会儿点重试，会先看东西到了没有', {
      n: Math.round(SAVE_WAIT_MS / 60_000),
    }),
  )
}

/** 把分享转存到自己的网盘，返回转存后的文件（网盘里的路径） */
async function saveShare(job: PanJob, h: JobHooks): Promise<PanFile[]> {
  const share = job.share!
  const again = !!job.remoteDir
  job.remoteDir ??= `panel/${new Date(job.createdAt).toISOString().slice(0, 10)}-${job.id.slice(0, 8)}`
  // 重试：上次可能已经转存好了，或者交上去还在排队，都不再提交一次
  if (again) {
    const items = await savedItems(job, h)
    if (arrived(job, items)) return items
    if (job.submitted) return waitSaved(job, h)
  }
  await bdpan(['mkdir', job.remoteDir], { signal: h.signal })
  job.submitted = true
  await h.changed()
  const pwd = share.pwd ? ['-p', share.pwd] : []
  const to = ['-d', job.remoteDir]
  let data: unknown
  try {
    data = await bdpan(
      share.all
        ? ['transfer', share.url, ...pwd, ...to]
        : ['transfer', 'select', share.url, '--fsid', job.files.map((f) => f.fsid).join(','), ...pwd, ...to],
      { signal: h.signal, timeoutMs: 5 * 60_000 },
    )
  } catch (e) {
    // 百度明确说没成的可以重新提交；超时说不清，留着记号，重试时先看东西到没到
    if (e instanceof PanCliError && e.kind !== 'timeout') job.submitted = false
    throw e
  }
  const direct = isSubmitted(data) ? [] : readFiles(data)
  job.openUrl = openUrlOf(data) || job.openUrl
  // 直接给了文件清单也再看一眼目录：清单里的大小和路径以网盘里实际的为准，顺便拿到打开地址
  const items = await savedItems(job, h)
  if (arrived(job, items)) return items
  return direct.length ? direct : waitSaved(job, h)
}

interface Sized {
  item: PanFile
  /** 算不出来是 undefined */
  size?: number
  /** 文件夹第一层有什么：命令行可能多套一层同名目录，靠它认 */
  children?: string[]
}

/** 每一项有多大：文件夹要一层层翻 */
async function sizeOf(item: PanFile, h: JobHooks): Promise<Sized> {
  if (!item.isDir) return { item, size: item.size }
  let size = 0
  let children: string[] | undefined
  const todo = [item.path]
  for (let n = 0; todo.length; n++) {
    if (n >= MAX_DIRS) return { item, children }
    try {
      const list = readFiles(await listRemote(relRemote(todo.shift()!), h.signal))
      children ??= list.map((f) => f.name)
      for (const f of list) {
        if (f.isDir) todo.push(f.path)
        else size += f.size
      }
    } catch (e) {
      if (h.signal.aborted || (e instanceof PanCliError && e.kind === 'auth')) throw e
      // 大小只影响进度条，翻不出来照样能下
      return { item, children }
    }
  }
  return { item, size, children }
}

/** 目录里实际写进去的字节数。类 Unix 上按占的块算：先占好位置的文件，长度从一开始就是满的 */
export async function dirBytes(dir: string): Promise<number> {
  let n = 0
  for (const e of await readdir(dir, { withFileTypes: true, recursive: true }).catch(() => [])) {
    if (!e.isFile()) continue
    const s = await stat(path.join(e.parentPath, e.name)).catch(() => null)
    if (!s) continue
    n += process.platform === 'win32' || !s.blocks ? s.size : Math.min(s.size, s.blocks * 512)
  }
  return n
}

/** 命令行下好的东西在哪：正常就是我们给的路径，多套了一层同名目录时往里认一层 */
export async function pickOutput(dir: string, name: string, isDir: boolean, children?: string[]) {
  const p = path.join(dir, name)
  const inner = path.join(p, name)
  const s = await stat(p).catch(() => null)
  if (s?.isFile() && !isDir) return p
  if (s?.isDirectory()) {
    if (!isDir) return existsSync(inner) ? inner : ''
    const got = await readdir(p)
    const nested = got.length === 1 && got[0] === name && !(children?.length === 1 && children[0] === name)
    return nested ? inner : p
  }
  // 名字和要的不一样（百度那边改过名）：临时目录里只有一样东西时就是它
  const only = await readdir(dir).catch(() => [])
  return only.length === 1 ? path.join(dir, only[0]!) : ''
}

/** 下一项到临时目录，核对大小后挪到保存目录 */
async function fetchItem(job: PanJob, s: Sized, base: number, h: JobHooks) {
  const name = localName(s.item.name)
  const dir = path.join(stageDir(job), 'files')
  await rm(dir, { recursive: true, force: true })
  await mkdir(dir, { recursive: true })
  const stop = new AbortController()
  // 每秒量一次临时目录：命令行自己不报进度
  const watch = (async () => {
    let full = 0
    while (!stop.signal.aborted) {
      const n = await dirBytes(dir)
      // 刚开始就满了：命令行先占好了整个文件，看不出下了多少
      full = s.size && n >= s.size * 0.98 ? full + 1 : 0
      job.blind = full > 2
      job.received = base + (s.size === undefined ? n : Math.min(n, s.size))
      h.progress()
      await sleep(1_000, undefined, { signal: stop.signal }).catch(() => {
        // 下完了把等待掐掉，马上收尾，不是出错
      })
    }
  })()
  try {
    await bdpan(['download', relRemote(s.item.path), path.join(dir, name)], { signal: h.signal, timeoutMs: 0 })
  } finally {
    stop.abort()
    await watch
    job.blind = false
  }
  const got = await pickOutput(dir, name, s.item.isDir, s.children)
  if (!got) throw new Error(t('命令行说下好了，但没找到文件：{name}', { name: s.item.name }))
  const st = await stat(got)
  const bytes = st.isFile() ? st.size : await dirBytes(got)
  if (s.size !== undefined && (st.isFile() ? bytes !== s.size : bytes < s.size * 0.99))
    throw new Error(
      t('{name} 下得不完整（{got} / {want}），点重试重新下这一个', {
        name: s.item.name,
        got: formatBytes(bytes),
        want: formatBytes(s.size),
      }),
    )
  const to = freePath(job.dir, name, existsSync)
  await rename(got, to)
  job.outputs.push(to)
  job.finished.push(keyOf(s.item))
}

/** 磁盘够不够放；查不到就不拦 */
async function checkSpace(dir: string, need: number) {
  const s = await statfs(dir).catch(() => null)
  if (s && s.bavail * s.bsize < need)
    throw new Error(t('{dir} 所在的磁盘空间不够放下这些文件，换个保存位置再试', { dir }))
}

export async function runJob(job: PanJob, h: JobHooks) {
  let items = job.files
  if (job.share) {
    job.status = 'saving'
    await h.changed()
    items = await saveShare(job, h)
    if (!items.length)
      throw new Error(t('转存后的目录是空的：{dir}', { dir: showRemote(`/apps/bdpan/${job.remoteDir}`) }))
  }
  if (job.via === 'client') return
  job.status = 'downloading'
  job.received = 0
  await h.changed()
  await mkdir(job.dir, { recursive: true })
  const sized: Sized[] = []
  for (const it of items) sized.push(await sizeOf(it, h))
  const known = sized.every((s) => s.size !== undefined)
  job.total = known ? sized.reduce((n, s) => n + s.size!, 0) : undefined
  const left = sized.filter((s) => !job.finished.includes(keyOf(s.item)))
  await checkSpace(
    job.dir,
    left.reduce((n, s) => n + (s.size ?? 0), 0),
  )
  let base = sized.filter((s) => !left.includes(s)).reduce((n, s) => n + (s.size ?? 0), 0)
  try {
    for (const s of left) {
      await fetchItem(job, s, base, h)
      base += s.size ?? 0
      job.received = base
      await h.changed()
    }
  } finally {
    await rm(stageDir(job), { recursive: true, force: true }).catch(() => {
      // 文件还被占着删不掉：只是多留一个临时目录，下次重试会先清
    })
  }
  if (job.total !== undefined) job.received = job.total
}
