/**
 * 钩子要先「信任」才会跑的 CLI（Codex）：面板自己的钩子怎么算信任（ADR 0049 第三期、ADR 0104）。
 * 以前是开始前用 config/batchWrite 把哈希写进 ~/.codex/config.toml，那是在面板外留东西；
 * 现在信任随启动参数带过去（-c hooks.state={…}，Codex 0.178 实测：和用户配置里已有的信任合并，不写任何文件）。
 * 哈希由 CLI 按命令内容算，面板算不出来：第一次先起一个只握手、查钩子的进程问出来，记在面板自己的缓存里，
 * 之后每轮直接带；命令或版本变了缓存键跟着变，重新问一次。
 */
import { createHash } from 'node:crypto'
import path from 'node:path'
import type { CliDefinition } from '../../../shared/clis.ts'
import { HOOK_SCRIPT_ENV, HOOK_URL_ENV } from '../../../shared/hooks/index.ts'
import { log } from '../../log.ts'
import { CACHE_DIR, readJson, writeJsonAtomic } from '../../store.ts'
import { runProcess } from '../process.ts'

export interface TrustEntry {
  key: string
  hash: string
}

interface Launch {
  command: string
  args: string[]
  cwd: string
  env: NodeJS.ProcessEnv
}
/** 一套命令问出来的结果：ok 是带上 entries 之后 CLI 确实认了 */
interface Saved {
  entries: TrustEntry[]
  ok: boolean
}

const FILE = () => path.join(CACHE_DIR, 'hook-trust.json')
const PROBE_TIMEOUT_MS = 20_000
// 模块状态：运行时，同一套命令同时起好几轮时只问一次
const pending = new Map<string, Promise<Saved>>()
const load = async () => ((await readJson(FILE())) ?? {}) as Record<string, Saved>

/** 这些参数里有没有面板自己的钩子（命令引用了转发脚本或面板地址的环境变量） */
export const hasPanelHooks = (args: string[]) =>
  args.some((x) => x.includes(HOOK_SCRIPT_ENV) || x.includes(HOOK_URL_ENV))

/** hooks/list 的回复里属于面板的那几条：来自启动参数、命令引用了面板的环境变量。用户自己配的、项目里的一条都不认 */
export function panelHooks(list: unknown): (TrustEntry & { trusted: boolean })[] {
  const data = (list as { result?: { data?: { hooks?: unknown[] }[] } })?.result?.data ?? []
  return data
    .flatMap((d) => (d.hooks ?? []) as Record<string, unknown>[])
    .filter(
      (h) =>
        h.source === 'sessionFlags' &&
        typeof h.key === 'string' &&
        typeof h.currentHash === 'string' &&
        [HOOK_SCRIPT_ENV, HOOK_URL_ENV].some((k) => String(h.command ?? '').includes(k)),
    )
    .map((h) => ({ key: h.key as string, hash: h.currentHash as string, trusted: h.trustStatus === 'trusted' }))
}

/** 把信任条目按定义里的模板拼成启动参数；键和哈希按 TOML 基本字符串转义（和 JSON 的写法一致） */
export function trustArgs(def: CliDefinition, entries: TrustEntry[]): string[] {
  const spec = def.hooks?.trustArgs
  if (!spec || !entries.length) return []
  const list = entries
    .map((e) => spec.entry.replaceAll('{key}', JSON.stringify(e.key)).replaceAll('{hash}', JSON.stringify(e.hash)))
    .join(',')
  return spec.args.map((a) => a.replaceAll('{entries}', list))
}

const sigOf = (command: string, version: string, args: string[]) =>
  createHash('sha1')
    .update(
      JSON.stringify([command, version, args.filter((a) => a.includes(HOOK_SCRIPT_ENV) || a.includes(HOOK_URL_ENV))]),
    )
    .digest('hex')

/** 起一个只握手、查钩子的进程，问出面板那几条钩子现在的键、哈希和信任状态；问完就停，不开会话 */
async function probe(o: Launch): Promise<ReturnType<typeof panelHooks>> {
  const stop = new AbortController()
  let found: ReturnType<typeof panelHooks> = []
  let write: ((s: string) => void) | undefined
  const send = (m: unknown) => write?.(JSON.stringify(m) + '\n')
  await runProcess({
    command: o.command,
    args: o.args,
    cwd: o.cwd,
    env: o.env,
    signal: stop.signal,
    timeoutMs: PROBE_TIMEOUT_MS,
    keepStdinOpen: true,
    onSpawn: (io) => {
      write = io.write
      send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'agent-panel', version: '1' } } })
    },
    onLine: (line) => {
      let m: { id?: number; error?: unknown } | undefined
      try {
        m = JSON.parse(line)
      } catch {
        return
      }
      if (m?.id === 1) {
        if (m.error) return stop.abort()
        send({ method: 'initialized' })
        send({ id: 2, method: 'hooks/list', params: { cwds: [o.cwd] } })
      } else if (m?.id === 2) {
        found = panelHooks(m)
        stop.abort()
      }
    },
  })
  return found
}

/**
 * 问出哈希，再带上信任参数起一次确认 CLI 真的认：老版本可能不认这个参数（甚至直接报错退出），
 * 没确认过的不带，免得把整轮执行带挂。认不认都记下来，同一套命令不会每轮都问
 */
async function learn(def: CliDefinition, o: Launch): Promise<Saved> {
  const hooks = await probe(o)
  if (!hooks.length) return { entries: [], ok: false }
  const entries = hooks.map(({ key, hash }) => ({ key, hash }))
  if (hooks.every((h) => h.trusted)) return { entries: [], ok: true }
  const again = await probe({ ...o, args: [...o.args, ...trustArgs(def, entries)] })
  return { entries, ok: again.length > 0 && again.every((h) => h.trusted) }
}

/**
 * 这一轮要带的信任参数。定义没说要信任、这一轮没装面板的钩子时为空；问不出来（旧版本没有 hooks/list）、
 * CLI 不认带过去的信任时也为空：这一轮的钩子不生效，适配器开始前会查到并提示用户
 */
export async function hookTrustArgs(def: CliDefinition, o: Launch & { version?: string }): Promise<string[]> {
  if (!def.hooks?.trustArgs || !hasPanelHooks(o.args)) return []
  const sig = sigOf(o.command, o.version ?? '', o.args)
  const saved = await load()
  let hit = saved[sig]
  if (!hit) {
    let job = pending.get(sig)
    if (!job) {
      job = learn(def, o)
        .catch((e) => {
          log.warn('agent', `${def.name} 的钩子信任没问出来`, { error: (e as Error).message })
          return { entries: [], ok: false } as Saved
        })
        .finally(() => pending.delete(sig))
      pending.set(sig, job)
    }
    hit = await job
    // 只留现在这一套命令的：命令、版本变了旧的就没用了，不让缓存越积越多
    await writeJsonAtomic(FILE(), { [sig]: hit })
  }
  return hit.ok ? trustArgs(def, hit.entries) : []
}

/**
 * 带了信任参数 CLI 还是不认（哈希对不上）：把记着「认了」的清掉，下一轮重新问。
 * 记着「不认」的留着：那是这个版本就不支持，清了只会每轮白问两次
 */
export async function forgetHookTrust(): Promise<void> {
  const saved = await load()
  const kept = Object.fromEntries(Object.entries(saved).filter(([, v]) => !v.ok))
  if (Object.keys(kept).length !== Object.keys(saved).length) await writeJsonAtomic(FILE(), kept)
}
