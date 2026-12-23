/**
 * 设置里的密钥怎么交给页面、怎么收回来（格式和对应关系在 shared/setting-fields/secrets.ts）。
 * 设置接口以前把 API 密钥原文整份返回：打开面板的页面、浏览器扩展、本机随便一个脚本读一次就都拿到了。
 * 现在一律只给末四位；真正要用密钥的地方（启动 CLI、读模型列表、测试连接、查余额）都在服务端，从存着的设置里取
 */
import type { ApiConfig, DetectedApi } from '../../shared/accounts.ts'
import { t } from '../../shared/i18n.ts'
import type { Settings } from '../../shared/schema.ts'
import { isMasked, knownSecret, mapSecrets, maskSecret } from '../../shared/setting-fields/secrets.ts'
import { detectApis } from '../cli/api-detect.ts'
import { SECRET_RES } from '../hooks/validate.ts'
import { getSettings } from '../settings.ts'

/** 按名字认：API_KEY、AUTH_TOKEN、SECRET_ACCESS_KEY……；MAX_OUTPUT_TOKENS 这种个数不是（TOKENS 不算 TOKEN） */
const SECRET_NAME = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|COOKIE)(_|$)/i
/** 按内容认：带账号密码的地址（代理常这么写） */
const URL_LOGIN = /:\/\/[^/\s:@]+:[^/\s@]+@/

/** 环境变量的值要不要遮：代理地址、开关、上限这些用户要看着改，只遮像密钥的 */
export function secretEnv(key: string, value: string): boolean {
  if (/^(\d+|true|false)$/i.test(value.trim())) return false
  return SECRET_NAME.test(key) || URL_LOGIN.test(value) || SECRET_RES.some((re) => re.test(value))
}

/** 交给页面的设置：密钥只留末四位 */
export const pageSettings = (s: Settings): Settings =>
  mapSecrets(s, (v, at) => ('api' in at || secretEnv(at.key, v) ? maskSecret(v) : v))

/** 识别到的 API 同样只给末四位；用户点「存到 API 配置」时按末四位从本机配置里取原文（storedKey） */
export const pageDetected = (list: DetectedApi[]): DetectedApi[] =>
  list.map((d) => ({ ...d, api: { ...d.api, apiKey: maskSecret(d.api.apiKey) } }))

type KeyOwner = Pick<ApiConfig, 'baseUrl'> & { id?: string; name?: string }

/** 从识别到的里面找：同一个地址的优先，存之前改过地址的按末四位认 */
function detectedKey(list: DetectedApi[], masked: string, api: KeyOwner): string | undefined {
  const same = list.filter((d) => maskSecret(d.api.apiKey) === masked)
  return (same.find((d) => d.api.baseUrl === api.baseUrl) ?? same[0])?.api.apiKey
}

/** 遮过的密钥对不上存着的任何一个：是用户能处理的事，接口按 400 回，写清重新填哪一个 */
export class SecretLost extends Error {
  constructor(name: string) {
    super(t('「{name}」的密钥只有末四位，对不上存着的任何一个：请重新填一遍密钥', { name }))
  }
}

/**
 * 页面提交的改动里遮过的密钥换回原文。返回的函数在存的那一刻、拿最新的一份算（updateSettings 里不能等）；
 * 只有新加的 API 才要去读一遍各个 CLI 的配置，所以先在外面读好。对不上的抛错，不把圆点存进去
 */
export async function secretFiller(patch: Record<string, unknown>) {
  const cur = await getSettings()
  const added = Array.isArray(patch.apis)
    ? (patch.apis as Partial<ApiConfig>[]).some(
        (a) => isMasked(String(a?.apiKey ?? '')) && !cur.apis.some((x) => x.id === a.id),
      )
    : false
  const found = added ? await detectApis() : []
  return (cur: Settings, next: Settings): Settings =>
    mapSecrets(next, (v, at) => {
      if (!isMasked(v)) return v
      const raw = knownSecret(cur, v, at) ?? ('api' in at ? detectedKey(found, v, at.api) : undefined)
      if (raw === undefined) throw new SecretLost('api' in at ? at.api.name : at.key)
      return raw
    })
}

/** 页面拿某个 API 来读模型、测试连接、查余额：密钥是遮过的就换成存着的那把（刚识别到、还没存的从本机配置里取） */
export async function storedKey<T extends { apiKey: string } & Partial<KeyOwner>>(api: T): Promise<T> {
  if (!isMasked(api.apiKey)) return api
  const saved = (await getSettings()).apis.find((x) => x.id === api.id)?.apiKey
  const apiKey = saved ?? detectedKey(await detectApis(), api.apiKey, { baseUrl: '', ...api })
  if (apiKey === undefined) throw new SecretLost(api.name ?? '')
  return { ...api, apiKey }
}
