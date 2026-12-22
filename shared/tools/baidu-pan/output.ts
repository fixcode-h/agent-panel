/**
 * 读 bdpan 命令行 --json 的输出。有三种形状：`{code,data,error}` 信封、直接一个对象、直接一个数组；
 * 出错时进程退出码可能还是 0，所以只看 JSON 里的 code（官方 troubleshooting.md 写明）。
 * 字段按官方文档（bdpan-commands.md）取，文档没写全的地方多认几个名字，认不出就当没有，不猜。
 */
import { t } from '../../i18n.ts'
import type { PanAccount, PanFile, PanVip } from './schema.ts'

/** auth 要（重新）授权；upgrade 命令行版本太低；busy 百度还有别的转存在跑；limit 一次转存太多；timeout 没等到结果，成没成不知道 */
export type PanErrorKind = 'auth' | 'upgrade' | 'busy' | 'limit' | 'timeout' | 'other'

export class PanCliError extends Error {
  kind: PanErrorKind
  /** kind 是 auth 时百度给的授权地址（已经确认过安全须知才有） */
  authUrl: string
  constructor(kind: PanErrorKind, message: string, authUrl = '') {
    super(message)
    this.kind = kind
    this.authUrl = authUrl
  }
}

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : undefined)
const str = (...v: unknown[]) => {
  for (const x of v) {
    if (typeof x === 'string' && x) return x
    if (typeof x === 'number') return String(x)
  }
  return ''
}
const num = (...v: unknown[]) => {
  for (const x of v) {
    const n = typeof x === 'string' && x.trim() ? Number(x) : x
    if (typeof n === 'number' && Number.isFinite(n)) return n
  }
  return 0
}
const yes = (v: unknown) => v === true || v === 1 || v === '1'

/** 16 位以上的整数（fs_id、task_id）先加引号再解析：直接 JSON.parse 会丢掉末几位 */
const keepBigInts = (s: string) => s.replace(/(:\s*)(\d{16,})(?=\s*[,}\]])/g, '$1"$2"')

/** 从输出里找出 JSON：前面可能夹着提示行 */
export function findJson(out: string): unknown {
  const text = keepBigInts(out.trim())
  const starts = [0, ...[...text.matchAll(/^[ \t]*[[{]/gm)].map((m) => m.index)]
  for (const i of starts) {
    try {
      return JSON.parse(text.slice(i))
    } catch {
      // 这一段不是完整的 JSON（前面的提示行也可能以括号开头），从下一处再试
    }
  }
  return undefined
}

/** 报错里去掉网址：授权地址带一次性的 key，分享链接带提取码，都不该留在日志和界面上 */
const hideUrls = (s: string) => s.replace(/https?:\/\/\S+/g, t('（链接）')).trim()

/** 百度的错误码换成能照着做的中文；不认识的保留原文 */
export function explainError(raw: string): PanCliError {
  const code = raw.match(/errno["\s]*[=:]\s*(-?\d+)/i)?.[1] ?? ''
  const say = (kind: PanErrorKind, m: string) => new PanCliError(kind, m)
  switch (code) {
    case '13003':
      return say('other', t('提取码不对或者没填'))
    case '13004':
      return say('other', t('这个分享已经失效、被取消或过期了'))
    case '13045':
      return say(
        'other',
        t('这是你自己分享的链接，不用再转存：在百度网盘里把文件放进「我的应用数据/bdpan」，再到「我的网盘」去下'),
      )
    case '13071':
      return say('busy', t('百度那边还有别的转存任务没做完'))
    case '13072':
    case '13073':
      return say('limit', t('超过一次能转存的文件数（普通账号 500 个，按文件夹里的全部文件算），请进文件夹分几次选'))
    case '20013':
      return say('other', t('百度没给这个目录的权限，重新授权一次再试'))
    case '-10':
      return say('other', t('网盘空间不够了，先在百度网盘里清理一些再试'))
  }
  if (/\b406\b/.test(raw)) return say('other', t('百度暂时拒绝了这次分享验证（HTTP 406），过一会儿再试'))
  if (/deadline exceeded|timed? ?out|超时/i.test(raw)) return say('timeout', t('连百度超时了，检查网络后再试'))
  return say('other', hideUrls(raw).slice(0, 400) || t('百度命令行没有返回结果'))
}

/** 拆信封、认出要授权和报错；返回里面的数据 */
export function readOutput(out: string, stderr = ''): unknown {
  const v = findJson(out)
  if (v === undefined) throw explainError(stderr || out)
  const o = obj(v)
  if (!o) return v
  const data = obj(o.data) ?? o
  const status = str(data.status)
  if (status === 'confirmation_required' || status === 'authorization_required')
    throw new PanCliError('auth', hideUrls(str(data.message)) || t('要先授权百度网盘'), str(data.auth_url))
  if (status === 'upgrade_required')
    throw new PanCliError('upgrade', t('百度命令行的版本太低了，点「更新 bdpan」重新装一次'))
  if ('code' in o && num(o.code) !== 0)
    throw explainError(str(o.error, o.message, data.message, stderr) || `code=${num(o.code)}`)
  return 'data' in o && o.data !== undefined && o.data !== null ? o.data : o
}

/** 修改时间：文档写的是带时区的字符串，也认秒、毫秒两种时间戳；认不出就当没给 */
function timeOf(v: unknown): number | undefined {
  const n = typeof v === 'number' || (typeof v === 'string' && /^\d+$/.test(v)) ? Number(v) : NaN
  const ms = n > 0 ? (n < 1e12 ? n * 1000 : n) : typeof v === 'string' ? Date.parse(v) : NaN
  return Number.isFinite(ms) && ms > 0 ? ms : undefined
}

const baseName = (p: string) => p.replace(/\/+$/, '').split('/').pop() ?? ''

function toFile(v: unknown): PanFile | null {
  const o = obj(v)
  if (!o) return null
  const path = str(o.path, o.remote_path)
  const name = str(o.server_filename, o.name, o.filename) || baseName(path)
  if (!name) return null
  const mtime = timeOf(o.server_mtime ?? o.mtime ?? o.local_mtime)
  return {
    fsid: str(o.fsid, o.fs_id),
    name,
    path,
    size: num(o.size),
    isDir: yes(o.isdir) || yes(o.is_dir),
    ...(mtime ? { mtime } : {}),
  }
}

/** 文件列表：ls 直接是数组；transfer、transfer list 在 files / list / items 里 */
export function readFiles(data: unknown): PanFile[] {
  const o = obj(data)
  const list = Array.isArray(data) ? data : (o?.files ?? o?.list ?? o?.items ?? [])
  return (Array.isArray(list) ? list : []).map(toFile).filter((f) => f !== null)
}

export const hasMore = (data: unknown) => yes(obj(data)?.has_more)

/** 转存只是交上去了、还没做完（异步任务） */
export const isSubmitted = (data: unknown) => str(obj(data)?.status) === 'submitted'

/** 在百度网盘里打开的地址：只认 pan.baidu.com 的 https 地址，别的一律不要 */
export function openUrlOf(data: unknown): string {
  const first = Array.isArray(data) ? data[0] : ((obj(data)?.files as unknown[] | undefined)?.[0] ?? data)
  const url = str(obj(first)?.return_url)
  return /^https:\/\/pan\.baidu\.com\//.test(url) ? url : ''
}

const vipOf = (o: Obj): PanVip => {
  if (o.vip_type === undefined || o.vip_type === null) return o.is_svip === true ? 'svip' : 'unknown'
  return (['normal', 'vip', 'svip'] as const)[num(o.vip_type)] ?? 'unknown'
}

/** whoami：authenticated 和 has_valid_token 都是 true 才算登录着 */
export function readWhoami(data: unknown): Pick<PanAccount, 'state' | 'name' | 'vip'> {
  const o = obj(data) ?? {}
  const on = o.authenticated === true && o.has_valid_token === true
  return {
    state: on ? 'in' : 'out',
    name: on ? str(o.username, o.user_name, o.netdisk_name, o.baidu_name, o.name) : '',
    vip: on ? vipOf(o) : 'unknown',
  }
}

export function readQuota(data: unknown): PanAccount['quota'] {
  const o = obj(data) ?? {}
  const total = num(o.total_bytes)
  return total > 0 ? { total, used: Math.max(0, num(o.used_bytes)) } : null
}

/** 登录命令的结果：不当成错误抛，pending 要把授权地址给用户 */
export function readLogin(out: string, stderr = ''): Pick<PanAccount, 'state' | 'authUrl' | 'message'> {
  try {
    const data = obj(readOutput(out, stderr))
    if (str(data?.status) === 'authenticated') return { state: 'in', authUrl: '', message: '' }
    return { state: 'error', authUrl: '', message: t('百度命令行没有返回登录结果') }
  } catch (e) {
    if (!(e instanceof PanCliError) || e.kind !== 'auth') throw e
    const ok = /^https:\/\/([a-z0-9-]+\.)*baidu\.com\//i.test(e.authUrl)
    return ok
      ? { state: 'pending', authUrl: e.authUrl, message: e.message }
      : { state: 'out', authUrl: '', message: e.message }
  }
}

/** 网盘路径给用户看的写法：百度网盘里显示成「我的应用数据」 */
export const showRemote = (p: string) => p.replace(/^\/apps\//, `${t('我的应用数据')}/`)
/** /apps/bdpan/a/b → a/b：命令行里用相对应用目录的写法。减号开头的名字前面加 ./，不然会被当成参数 */
export const relRemote = (p: string) => p.replace(/^\/apps\/bdpan\/?/, '').replace(/^-/, './-')
