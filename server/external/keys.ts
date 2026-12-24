/** 每个 Agent 一份的接入凭据 mount/keys/<cli>.json（ADR 0114）：挂载时生成，卸下就删。只在这个文件里，不进配置、日志和报错 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import type { IncomingHttpHeaders } from 'node:http'
import path from 'node:path'
import type { CliDefinition } from '../../shared/clis.ts'
import { FILE_VERSION, MOUNT_FILES, parseKey, type HookFormat, type KeyFile } from '../../shared/external/files.ts'
import { parseBearer } from '../../shared/external/protocol.ts'
import { retryBusy } from '../disk/busy-retry.ts'
import { mountRoot } from '../mounts/dir/paths.ts'
import { putFile } from '../mounts/dir/write-tree.ts'

const keysDir = () => path.join(mountRoot(), MOUNT_FILES.keys)
const keyPath = (cli: string) => path.join(keysDir(), `${cli}.json`)

const droppers = new Set<(cli: string) => void>() // 模块状态：接线，入口登记时加：断开会话、取消作业

/** 凭据作废时回调 */
export const onKeyDropped = (fn: (cli: string) => void) => {
  droppers.add(fn)
  return () => void droppers.delete(fn)
}

const usable = (r: ReturnType<typeof parseKey>, cli: string): KeyFile | undefined =>
  r && r !== 'newer' && r.cli === cli ? r : undefined

/** 钩子程序不认识 CLI，要用到的写法放进凭据文件交给它 */
function hookFormat({ hooks: h }: CliDefinition): { hooks?: HookFormat } {
  if (!h) return {}
  const { dropInput, skipWhen, toolNames, toolFields, editCommands } = h
  const { deny, context } = h.events['tool.before'] ?? {}
  return { hooks: { dropInput, skipWhen, toolNames, toolFields, editCommands, deny, context } }
}

/** 有凭据就留着原来那个，只更新 outside、guards、hooks；没有才新发 */
export async function ensureKey(def: CliDefinition, guards: readonly string[]): Promise<void> {
  const text = await readFile(keyPath(def.id), 'utf8').catch(() => undefined)
  const old = usable(parseKey(text), def.id)
  const next: KeyFile = {
    v: FILE_VERSION,
    // 只含字母数字：要拼进请求头，用户自己加的 CLI 的 id 里什么字符都可能有
    id: old?.id ?? randomBytes(8).toString('hex'),
    key: old?.key ?? randomBytes(32).toString('base64url'),
    cli: def.id,
    cliName: def.name,
    outside: def.mount?.outside ?? {},
    guards: [...guards].sort(),
    ...hookFormat(def),
    createdAt: old?.createdAt || new Date().toISOString(),
  }
  const want = `${JSON.stringify(next, null, 2)}\n`
  if (want !== text) await putFile(keyPath(def.id), Buffer.from(want, 'utf8'), 0o600)
}

/** 删凭据、断开它的会话、取消它还在跑的作业、删 tools/<cli>/。要在配置里的指向撤掉以后才调 */
export async function dropKey(cli: string): Promise<void> {
  await retryBusy(() => rm(keyPath(cli), { force: true }))
  for (const fn of droppers) fn(cli)
  // 清单缓存还在的话，下次挂上之前转接程序会拿旧清单来回
  await rm(path.join(mountRoot(), MOUNT_FILES.tools, cli), { recursive: true, force: true })
}

/**
 * 现在有效的凭据。每次都从盘上读（一共一两个小文件）：清理脚本在面板开着时把它删了，也马上失效
 */
function keys(): KeyFile[] {
  let names: string[]
  try {
    names = readdirSync(keysDir())
  } catch {
    return [] // 还没挂载过
  }
  return names.flatMap((n) => {
    if (!n.endsWith('.json')) return []
    try {
      return usable(parseKey(readFileSync(path.join(keysDir(), n), 'utf8')), n.slice(0, -5)) ?? []
    } catch {
      return [] // 刚好被删掉
    }
  })
}

/** 比两串的摘要：长度一样，按固定时间比，不能靠响应快慢一位一位猜 */
function same(a: string, b: string) {
  const sum = (s: string) => createHash('sha256').update(s).digest()
  return timingSafeEqual(sum(a), sum(b))
}

/** 认出是谁在调：每个请求都重新认，凭据作废后马上失效 */
export function whoIs(headers: IncomingHttpHeaders): { cli: string; cliName: string } | undefined {
  const given = parseBearer(headers.authorization)
  if (!given) return undefined
  const k = keys().find((x) => x.id === given.id)
  return k && same(k.key, given.key) ? { cli: k.cli, cliName: k.cliName } : undefined
}

/** hello 的回答：证明自己手里也有这份凭据，转接程序对上了才把凭据发过来。没有这个编号返回 undefined */
export function helloProof(id: string, nonce: string): string | undefined {
  const k = keys().find((x) => x.id === id)
  return k && createHmac('sha256', k.key).update(nonce).digest('base64url')
}
