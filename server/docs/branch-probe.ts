/**
 * 问版本管理「这个项目现在在哪个分支」（用户 2026-12-02 定，修订 ADR 0052 的「只按项目文件夹认」）：
 * 同一个工作区里切 stream（p4 switch）或 svn switch 时，项目目录不变，按目录名认出来的分支永远是同一个，
 * 「别的分支写的模块文档」就认不出来，A 分支写的文档到了 B 分支被判成过时清理掉。
 *
 * - P4：工作区绑了 stream 就用 stream 名（//Proj/Dev → Dev，`p4 client -o`，一次就够）；不跑 p4 where
 *   （用户 2026-11-23：「p4 where 不要用这个」，慢的时候几秒）。没有 stream 的经典 depot 认不出，退回按目录名；
 * - SVN：`svn info` 的相对地址里 branches/<名字>、tags/<名字>、trunk；
 * - 问不出来（没装、连不上、超时）返回 undefined，调用方退回按目录名认。
 *
 * 不让版本管理拖慢对话：结果按项目目录记 30 分钟，过期后先用旧的、后台再问；第一次最多等 3 秒，
 * 没问完先按目录名认，问完的结果下一次用上。切了 stream 最多晚半小时认出来，急的话在项目设置里手填
 */
import { vcsExec } from '../vcs/run.ts'
import type { DocVcs } from '../../shared/doc-root.ts'

type Probe = (projectPath: string, vcs: DocVcs) => Promise<string | undefined>

const TTL_MS = 30 * 60_000
const TIMEOUT_MS = 10_000
/** 第一次问最多等这么久：再慢就先按目录名认，不让提示词等 P4 */
const FIRST_WAIT_MS = 3_000

interface Entry {
  at: number
  /** 问完的结果（还没问完时没有） */
  done?: { name: string | undefined }
  running?: Promise<string | undefined>
}
const cache = new Map<string, Entry>() // 模块状态：缓存，丢了重问

/** stream 名的最后一段：//Proj/Dev-Feature → Dev-Feature */
export function branchOfStream(stream: string): string | undefined {
  const s = stream.trim()
  if (!s.startsWith('//')) return undefined
  return s.split('/').filter(Boolean).pop()
}

/** svn 相对地址里的分支：^/branches/dev/Game → dev，^/trunk/Game → trunk */
export function branchOfSvnUrl(url: string): string | undefined {
  const u = url.trim()
  const m = /\/(?:branches|tags)\/([^/]+)/.exec(u)
  if (m) return decodeURIComponent(m[1])
  return /\/trunk(?:\/|$)/.test(u) ? 'trunk' : undefined
}

const out = (r: { ok: boolean; stdout: Buffer }) => (r.ok ? r.stdout.toString('utf8').trim() : '')

async function probeP4(projectPath: string) {
  const r = await vcsExec('p4', ['-ztag', '-F', '%Stream%', 'client', '-o'], projectPath, { timeoutMs: TIMEOUT_MS })
  return branchOfStream(out(r))
}

async function probeSvn(projectPath: string) {
  const url = out(
    await vcsExec('svn', ['info', '--show-item', 'relative-url', '.'], projectPath, { timeoutMs: TIMEOUT_MS }),
  )
  return branchOfSvnUrl(url)
}

// 模块状态：运行时，测试换掉问版本管理的办法；正式运行一直是默认那个
let probe: Probe = (p, vcs) => (vcs === 'p4' ? probeP4(p) : probeSvn(p))

/** 后台问一次，问完记下结果 */
function refresh(key: string, e: Entry, projectPath: string, vcs: DocVcs) {
  e.running ??= probe(projectPath, vcs)
    .catch(() => undefined)
    .then((name) => {
      e.done = { name }
      e.at = Date.now()
      e.running = undefined
      return name
    })
  cache.set(key, e)
  return e.running
}

/** 项目现在所在的分支（版本管理认出来的）；认不出、第一次没在 3 秒内问完时返回 undefined */
export async function vcsBranchName(projectPath: string, vcs: DocVcs): Promise<string | undefined> {
  const key = `${vcs}:${projectPath}`
  const e = cache.get(key) ?? { at: 0 }
  if (e.done) {
    if (Date.now() - e.at >= TTL_MS) void refresh(key, e, projectPath, vcs)
    return e.done.name
  }
  const running = refresh(key, e, projectPath, vcs)
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<undefined>((r) => {
    timer = setTimeout(() => r(undefined), FIRST_WAIT_MS)
    timer.unref?.()
  })
  try {
    return await Promise.race([running, late])
  } finally {
    clearTimeout(timer)
  }
}

/** 测试用：换掉问版本管理的办法，并清掉记着的结果 */
export function setBranchProbe(fn?: Probe) {
  probe = fn ?? ((p, vcs) => (vcs === 'p4' ? probeP4(p) : probeSvn(p)))
  cache.clear()
}
