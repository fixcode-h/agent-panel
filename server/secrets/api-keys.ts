/**
 * 供应商（设置里 apis 的一条）的密钥放哪：加密存在 secrets/store.json 的 api 命名空间，名字是供应商 id；
 * settings.json 里的 apiKey 一律是空的，不会跟着 cat 一下设置文件、发出去的设置文件漏出去。
 *
 * 只在读写设置文件的那一处（server/settings.ts）用：读的时候填进内存，写的时候抹掉。
 * 别处照旧从 getSettings() 取 api.apiKey，不用知道它存在哪。
 *
 * 最怕丢，几条规矩：
 * - 先存进加密存放、从盘上解得回来，文件里的明文才抹掉；存不进去就让明文留在文件里，那是唯一的一份；
 * - 文件里有明文就以它为准（退回旧版本后又填的、手工填的、测试脚本写的），读到就搬走；
 * - 加密存放里的只在用户自己清掉密钥、删掉供应商时才删。解不开的、文件一时读不了的，内存里也是空的，
 *   不能当成用户清掉了；导入备份后对不上的也留着，导入能撤回，删了就找不回来
 */
import type { ApiConfig } from '../../shared/accounts.ts'
import { localApi } from '../../shared/cli/api-vendors.ts'
import { t } from '../../shared/i18n.ts'
import { providerName } from '../../shared/providers/problem.ts'
import type { Settings } from '../../shared/schema.ts'
import { log } from '../log.ts'
import { DATA_DIR } from '../store.ts'
import { secretStore, type SecretsAt } from './store.ts'

/** 命名空间：迁移 0029 也用它 */
export const API_KEYS = 'api'
const box = secretStore(DATA_DIR)

type Keyed = Pick<ApiConfig, 'id' | 'apiKey'>
type Keys = Record<string, string>

/** 供应商 id → 密钥，没填的不算。id 重复时按第一个（各处找供应商也是找到第一个） */
export function keysOf(apis: readonly Keyed[]): Keys {
  const out: Keys = {}
  for (const a of apis) if (a.apiKey) out[a.id] ??= a.apiKey
  return out
}
/** 写进文件的样子：safe 里有的（加密存好了）抹空，别的原样留着 */
export const withoutKeys = <T extends Keyed>(apis: readonly T[], safe: Keys): T[] =>
  apis.map((a) => (a.apiKey && safe[a.id] === a.apiKey ? { ...a, apiKey: '' } : a))

// 模块状态：运行时，重新读一次设置就重算；重启丢了的只有「还没存成」的那几项，那时已经报过错
const state = {
  /** 存着密钥、但解不开（或读不出来）的供应商：内存里是空的 */
  lost: new Set<string>(),
  /** 明文还留在设置文件里的：没能搬进加密存放 */
  plain: new Set<string>(),
  /** 用户刚填、还没存进加密存放的 */
  fresh: new Map<string, string>(),
  /** 要从加密存放里删的：清掉了密钥，或者整个供应商删了 */
  gone: new Map<string, 'cleared' | 'removed'>(),
  /** 解不开是因为文件读不了、坏了，不是单独哪一条坏：过几秒再试，说不定就好了 */
  unread: false,
  /** 上次试是什么时候 */
  triedAt: 0,
}
/** 文件读不出来时隔多久再试：读设置的地方很多，不能每次都去等一个被占着的文件 */
const RETRY_MS = 3000

/** 设置文件要换掉（导入、还原）：记着的都是旧那一份的 */
export function forgetApiKeys() {
  state.lost.clear()
  state.plain.clear()
  state.fresh.clear()
  state.gone.clear()
  state.unread = false
}

/** 密钥解不开、要重新填的供应商 id */
export const lostApiKeys = (): readonly string[] => [...state.lost]

/** 要走这一家、它的密钥又解不开：说给用户的话，没事时是空串。启动前就拦下，不让 CLI 去报一个看不懂的 401 */
export function lostKeyText(api: string, settings: Pick<Settings, 'apis'>): string {
  if (!state.lost.has(api)) return ''
  return t('{provider} 的密钥解不开了，请重新填（设置 → 模型）', { provider: providerName(api, settings) })
}

/** 加密存放整个读不出来（store.json 坏了）时 blind：不知道哪几家存过密钥 */
async function stored(): Promise<SecretsAt & { blind?: boolean }> {
  try {
    return await box.all(API_KEYS)
  } catch (e) {
    return { values: {}, lost: [], error: (e as Error).message, blind: true }
  }
}

/** 读设置：把加密存放里的密钥填进去。返回内存里用的那份，和文件要不要重写（有明文刚搬走） */
export async function openApiKeys(s: Settings): Promise<{ settings: Settings; dirty: boolean }> {
  forgetApiKeys()
  const at = await stored()
  const apis = s.apis.map((a) => (a.apiKey ? a : { ...a, apiKey: at.values[a.id] ?? '' }))
  for (const a of s.apis) {
    // 本机的接口（Ollama）多半不用密钥：连名单都读不出来的时候不说它丢了密钥
    if (a.apiKey) state.plain.add(a.id)
    else if (at.lost.includes(a.id) || (at.blind && !localApi(a))) state.lost.add(a.id)
  }
  noteTry(at)
  if (state.lost.size)
    log.error('secrets', '有供应商的密钥解不开', { apis: [...state.lost].join(','), error: at.error })
  const settings = { ...s, apis }
  if (!state.plain.size) return { settings, dirty: false }
  const file = await sealApiKeys(settings)
  return { settings, dirty: s.apis.some((a, i) => a.apiKey && !file.apis[i].apiKey) }
}

/**
 * 要存新的一份设置了：比出用户换了、清了哪几把。在改内存的那一刻同步算，不能等到写文件时再比：
 * 那时内存里可能又变了，而「现在是空的」也可能是解不开，不是用户清掉的
 */
export function noteKeyChanges(prev: Settings | null, next: Settings) {
  const before = keysOf(prev?.apis ?? [])
  const after = keysOf(next.apis)
  for (const { id } of prev?.apis ?? []) {
    if (!next.apis.some((a) => a.id === id)) state.gone.set(id, 'removed')
    else if (before[id] && !after[id]) state.gone.set(id, 'cleared')
  }
  for (const [id, key] of Object.entries(after)) {
    state.gone.delete(id)
    if (before[id] !== key) state.fresh.set(id, key)
  }
}

/**
 * 写设置文件之前：密钥放进加密存放，返回要写进文件的那一份。
 * 用户刚填的存不进去就抛（文件不写，明文也不落盘）；没换过密钥的，加密存放坏了也不耽误存别的设置
 */
export async function sealApiKeys(s: Settings): Promise<Settings> {
  const safe = keysOf(s.apis)
  try {
    // 每次都按盘上现在的比，不靠记着的：运行中 secrets/ 被删掉、被换掉，下一次保存就补回来
    const at = await box.all(API_KEYS)
    await box.update(API_KEYS, Object.fromEntries(Object.entries(safe).filter(([id, key]) => at.values[id] !== key)))
    state.plain.clear()
    for (const [id, key] of Object.entries(safe)) {
      state.lost.delete(id)
      // 排在后面的那次保存可能又换了一把，它的还没存
      if (state.fresh.get(id) === key) state.fresh.delete(id)
    }
  } catch (e) {
    if (Object.entries(safe).some(([id, key]) => state.fresh.get(id) === key)) throw e
    log.error('secrets', '供应商的密钥没能放进加密存放，设置文件里原来怎么放的还怎么放', e)
    for (const id of state.plain) delete safe[id]
  }
  return { ...s, apis: withoutKeys(s.apis, safe) }
}

/** 设置文件写好以后：用户清掉的、删掉的供应商，加密存放里的也删。放在后面：文件没写成时供应商还在，密钥不能先没了 */
export async function dropGoneKeys() {
  const gone = [...state.gone]
  if (!gone.length) return
  try {
    await box.update(API_KEYS, Object.fromEntries(gone.map(([id]) => [id, ''])))
  } catch (e) {
    // 清掉的没删成要说：重启以后它又回来了。供应商已经删了的，留着一条没人用的不碍事
    if (gone.some(([, why]) => why === 'cleared')) throw e
    log.error('secrets', '删掉的供应商，加密存放里的密钥没删成', e)
  }
  for (const [id, why] of gone) {
    if (state.gone.get(id) === why) state.gone.delete(id)
    state.lost.delete(id)
  }
}

function noteTry(at: SecretsAt) {
  state.unread = !!at.error && !!state.lost.size
  state.triedAt = Date.now()
}

/** 上次是文件读不出来，而且隔了几秒了：该再试一次 */
export const shouldReopen = () => state.unread && Date.now() - state.triedAt >= RETRY_MS

/** 上次解不开的再试一次（文件刚才被占着、用户把 key 文件放回来了）：返回现在解得开的 */
export async function reopenLostKeys(): Promise<Keys> {
  if (!state.lost.size) return {}
  // 先记时间再读：同时来的几个只让第一个去等
  state.triedAt = Date.now()
  const at = await stored()
  const found: Keys = {}
  for (const id of [...state.lost]) {
    if (at.values[id]) found[id] = at.values[id]
    // 读得到了、里面没有这一家：本来就没填过，不是丢了
    if (!at.error && !at.lost.includes(id)) state.lost.delete(id)
  }
  noteTry(at)
  return found
}
