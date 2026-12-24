import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { chmod, mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { t } from '../../shared/i18n.ts'
import { retryBusy } from '../disk/busy-retry.ts'
import { DATA_DIR, writeJsonAtomic, writeTextAtomic } from '../store.ts'

/**
 * 本机保密项（令牌、密钥）：加密存在数据目录 secrets/ 下，不进 settings.json。
 *
 * 为什么不直接放设置里：settings.json 是明文，Agent 在终端里 cat 一下就能拿到令牌，绕开插件的权限闸直接调外部接口；
 * 设置还会被导出备份、贴给别人排查。这里按命名空间（插件是 plugin:<id>，供应商的密钥是 api）存，AES-256-GCM 加密，
 * 解密用的 key 在同目录的 key 文件（只给本机用户读写）。挡的是「顺手读到」和「跟着备份出去」，挡不住专门来解密的本机进程。
 * 数据导出的 PATHS 里没有 secrets/，备份不会带走（server/data.ts）。
 *
 * 最怕丢：key 换了一把，存着的全部解不开。以前 key 文件一时读不出来（被杀毒软件占着、权限不对）就当成没有、
 * 重新生成一把盖上去，所有密钥跟着没了；store.json 读不出来当成空的，下一次写就把别的都盖掉。所以：
 * - 只有 key 不在、而且一项都没存过，才生成新的；读不了、长度不对、存着东西 key 却没了，一律报错，不碰原来的文件；
 * - key 和 store.json 都不在内存里留副本：运行中文件被换掉、删掉，要按盘上现在的样子来，不能写出一份重启后解不开的；
 * - 写完从盘上重新读一遍、解开比对过才算存好（调用方接着就会把明文抹掉）。
 */

/** 存密钥的文件读不了、坏了：message 直接给用户看，写清是哪个文件、怎么办 */
export class SecretFileError extends Error {}

type Box = { iv: string; tag: string; data: string }
type Store = Record<string, Record<string, Box>>

/** 一个命名空间里的全部。lost 是存着、但解不开的；整个 key 都用不了时全在 lost 里，error 是原因 */
export interface SecretsAt {
  values: Record<string, string>
  lost: string[]
  error?: string
}

export interface SecretStore {
  /** 读一项；没有、或这一项解不开时返回空串（等于没设置，让用户重填，不抛错卡住插件）。文件读不了抛 SecretFileError */
  get(ns: string, name: string): Promise<string>
  /** 读一个命名空间的全部 */
  all(ns: string): Promise<SecretsAt>
  /** 改几项，没提到的不动；空串是删掉。存进去的都从盘上解开核对过才返回 */
  update(ns: string, patch: Record<string, string>): Promise<void>
  /** 删掉一个命名空间 */
  drop(ns: string): Promise<void>
}

const missing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT'

/** 读一个文件；不存在是 undefined。Windows 上刚写完常被占用，等一会儿再试；还读不了就抛，绝不当成不存在 */
async function readIfAny(file: string): Promise<Buffer | undefined> {
  try {
    return await retryBusy(() => readFile(file), 4)
  } catch (e) {
    if (missing(e)) return undefined
    throw new SecretFileError(
      t('读不了 {file}：{error}。看看它是不是被别的程序占着、当前用户有没有权限读', {
        file,
        error: (e as Error).message,
      }),
    )
  }
}

function seal(key: Buffer, value: string): Box {
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', key, iv)
  const data = Buffer.concat([c.update(value, 'utf8'), c.final()])
  return { iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') }
}

/** 解不开（key 换过、内容被改坏）返回空串 */
function unseal(key: Buffer, b: Box): string {
  try {
    const d = createDecipheriv('aes-256-gcm', key, Buffer.from(b.iv, 'base64'))
    d.setAuthTag(Buffer.from(b.tag, 'base64'))
    return Buffer.concat([d.update(Buffer.from(b.data, 'base64')), d.final()]).toString('utf8')
  } catch {
    // GCM 校验不过就会到这里：存的时候不收空串，所以空串只可能是解不开
    return ''
  }
}

function openStore(dir: string): SecretStore {
  const keyFile = path.join(dir, 'key')
  const file = path.join(dir, 'store.json')

  /** 坏了就抛，不当成空的：当成空的话下一次写会把别的全盖掉 */
  async function load(): Promise<Store> {
    const text = (await readIfAny(file))?.toString('utf8')
    if (text === undefined) return {}
    try {
      const s: unknown = JSON.parse(text)
      if (s && typeof s === 'object' && !Array.isArray(s)) return s as Store
      throw new Error('not an object')
    } catch (e) {
      throw new SecretFileError(
        t('存密钥的文件 {file} 坏了：{error}。面板没有动它：能修就修好，修不好就把它改个名字，再把密钥重新填一遍', {
          file,
          error: (e as Error).message,
        }),
      )
    }
  }

  /** 解密用的 key。create：存第一项的时候才生成；s 是现在存着的，里面有东西就绝不生成 */
  async function key(s: Store, create = false): Promise<Buffer> {
    const old = await readIfAny(keyFile)
    if (old?.length === 32) return old
    if (old)
      throw new SecretFileError(
        t(
          '解密用的文件 {file} 坏了（应该是 32 字节，现在是 {n}），存着的密钥和令牌都解不开。先换回好的那一份；找不回来就把它和 {store} 都改个名字，再把密钥重新填一遍',
          { file: keyFile, n: old.length, store: file },
        ),
      )
    if (!create || Object.keys(s).length)
      throw new SecretFileError(
        t(
          '解密用的文件 {file} 不见了，存着的密钥和令牌都解不开。先把它放回来；找不回来就把 {store} 改个名字，再把密钥重新填一遍',
          { file: keyFile, store: file },
        ),
      )
    await mkdir(dir, { recursive: true, mode: 0o700 })
    // 先落盘再用：断电以后 store.json 在、key 却是空的，等于全丢
    await writeTextAtomic(keyFile, randomBytes(32), 0o600)
    // 文件系统不支持权限时改不了（有的网络盘、U 盘），不影响用
    await chmod(keyFile, 0o600).catch(() => {})
    return key(s)
  }

  // 模块状态：排队，同一个目录的写入一个接一个，两次同时读改写会丢一次
  let queue: Promise<unknown> = Promise.resolve()
  const serial = <T>(fn: () => Promise<T>) => {
    const p = queue.then(fn, fn)
    queue = p.catch(() => {})
    return p
  }

  async function all(ns: string): Promise<SecretsAt> {
    const s = await load()
    const boxes = Object.entries(s[ns] ?? {})
    if (!boxes.length) return { values: {}, lost: [] }
    let k: Buffer
    try {
      k = await key(s)
    } catch (e) {
      return { values: {}, lost: boxes.map(([name]) => name), error: (e as Error).message }
    }
    const out: SecretsAt = { values: {}, lost: [] }
    for (const [name, b] of boxes) {
      const v = unseal(k, b)
      if (v) out.values[name] = v
      else out.lost.push(name)
    }
    return out
  }

  return {
    all,
    async get(ns, name) {
      const s = await load()
      const b = s[ns]?.[name]
      return b ? unseal(await key(s), b) : ''
    },
    update: (ns, patch) =>
      serial(async () => {
        const s = await load()
        const put = Object.entries(patch).filter(([, v]) => v)
        const cur = { ...s[ns] }
        const gone = Object.keys(patch).filter((name) => !patch[name] && name in cur)
        if (!put.length && !gone.length) return
        // 只删不存的用不着 key：key 坏了的时候也要删得掉
        const k = put.length ? await key(s, true) : undefined
        for (const [name, v] of put) cur[name] = seal(k!, v)
        for (const name of gone) delete cur[name]
        const { [ns]: _old, ...rest } = s
        await writeJsonAtomic(file, Object.keys(cur).length ? { ...rest, [ns]: cur } : rest, false, 0o600)
        if (!put.length) return
        const at = await all(ns)
        if (put.some(([name, v]) => at.values[name] !== v))
          throw new SecretFileError(
            t('密钥存进 {file} 以后读不回来：{error}', { file, error: at.error ?? t('解出来的和存进去的不一样') }),
          )
      }),
    drop: (ns) =>
      serial(async () => {
        const { [ns]: old, ...rest } = await load()
        if (old) await writeJsonAtomic(file, rest, false, 0o600)
      }),
  }
}

// 模块状态：排队，同一个目录共用一条写入队列（导入备份时迁移和正在跑的面板会写同一个目录）
const stores = new Map<string, SecretStore>()
/** 某个数据目录的保密项；迁移、测试传自己的目录 */
export function secretStore(dataDir: string): SecretStore {
  const dir = path.resolve(dataDir, 'secrets')
  const at = stores.get(dir) ?? openStore(dir)
  stores.set(dir, at)
  return at
}

const main = secretStore(DATA_DIR)

export const getSecret = main.get
/** 写一项；value 为空串时删掉 */
export const setSecret = (ns: string, name: string, value: string) => main.update(ns, { [name]: value })
/** 删掉一个命名空间（删除插件时） */
export const dropSecrets = main.drop

/** 界面上显示用：只给「设没设」和末 4 位，原文不出服务端 */
export async function secretHints(ns: string): Promise<Record<string, { tail: string }>> {
  const { values, error } = await main.all(ns)
  // 整个 key 都用不了：报出来，不显示成「一项都没设」，不然用户会以为要从头填
  if (error) throw new SecretFileError(error)
  return Object.fromEntries(Object.entries(values).map(([k, v]) => [k, { tail: v.length > 8 ? v.slice(-4) : '' }]))
}
