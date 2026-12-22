/**
 * 「程序走代理」的配置和保密项。
 *
 * 配置写数据目录 app-proxy/config.json；订阅地址、静态 IP 密码、内核口令走 server/secrets（加密，不进导出备份）。
 * 订阅内容（节点）是一个只给本人读写的文件：内核要直接读它。数据导出的清单里没有 app-proxy/，备份不会带走。
 */
import { randomBytes } from 'node:crypto'
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { AppProxyConfig, AppProxyNode } from '../../../shared/tools/app-proxy/schema.ts'
import { getSecret, setSecret } from '../../secrets/store.ts'
import { DATA_DIR, writeJsonAtomic } from '../../store.ts'

export const APP_PROXY_DIR = path.join(DATA_DIR, 'app-proxy')
/** 内核的工作目录：节点文件必须在它下面，内核才肯读 */
export const KERNEL_DIR = path.join(APP_PROXY_DIR, 'kernel')
const FILE = path.join(APP_PROXY_DIR, 'config.json')
const NS = 'tool:app-proxy'

export const subUrlKey = (id: string) => `sub:${id}`
export const passwordKey = (id: string) => `password:${id}`
export const secret = (k: string) => getSecret(NS, k)
export const putSecret = (k: string, v: string) => setSecret(NS, k, v)

export const newId = () => randomBytes(4).toString('hex')

// 模块状态：缓存，丢了从文件读回
let cached: AppProxyConfig | undefined

export async function loadConfig(): Promise<AppProxyConfig> {
  if (cached) return cached
  const raw = await readFile(FILE, 'utf8').catch(() => '')
  let data: unknown = {}
  try {
    data = raw ? JSON.parse(raw) : {}
  } catch {
    // 文件写坏了（断电）：当成空名单，让用户重新加；接管组件那边的名单还在，程序仍然断着网，不会悄悄直连
    data = {}
  }
  const p = AppProxyConfig.safeParse(data)
  cached = p.success ? p.data : AppProxyConfig.parse({})
  return cached
}

// 模块状态：排队，同时两次改动读改写会丢一次
let queue: Promise<unknown> = Promise.resolve()

/** 改配置：拿到一份副本改，校验过再存。返回新的配置 */
export function patchConfig(fn: (c: AppProxyConfig) => void): Promise<AppProxyConfig> {
  const run = async () => {
    const next = structuredClone(await loadConfig())
    fn(next)
    const ok = AppProxyConfig.parse(next)
    await mkdir(APP_PROXY_DIR, { recursive: true })
    await writeJsonAtomic(FILE, ok, false, 0o600)
    cached = ok
    return ok
  }
  const p = queue.then(run, run)
  queue = p.catch(() => {})
  return p
}

/** 节点文件相对内核工作目录的路径 */
export const subFile = (id: string) => `./subs/${id}.yaml`
const nodesFile = (id: string) => path.join(KERNEL_DIR, 'subs', `${id}.json`)

export async function writeSubFile(id: string, body: string) {
  const file = path.join(KERNEL_DIR, 'subs', `${id}.yaml`)
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  await writeFile(file, body, { mode: 0o600 })
  // 覆盖已有文件时 mode 不生效
  await chmod(file, 0o600)
}

export async function dropSubFile(id: string) {
  await rm(path.join(KERNEL_DIR, 'subs', `${id}.yaml`), { force: true })
  await rm(nodesFile(id), { force: true })
}

const NodeList = z.array(AppProxyNode.omit({ ms: true }))
export type StoredNode = z.infer<typeof NodeList>[number]
export const writeNodes = (id: string, nodes: StoredNode[]) => writeJsonAtomic(nodesFile(id), nodes, true, 0o600)
export async function readNodes(id: string): Promise<StoredNode[]> {
  const raw = await readFile(nodesFile(id), 'utf8').catch(() => '')
  if (!raw) return []
  try {
    return NodeList.parse(JSON.parse(raw))
  } catch {
    // 写坏了：当没有节点，更新一次订阅就有了
    return []
  }
}
