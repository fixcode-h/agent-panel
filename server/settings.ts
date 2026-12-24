import { mkdir, rename } from 'node:fs/promises'
import path from 'node:path'
import { CliSettings, SETTINGS_DEFAULTS_VERSION, Settings } from '../shared/schema.ts'
import { CLIS } from '../shared/clis.ts'
import { defaultSettings, migrateRemovedClis, migrateSettingsDefaults } from '../shared/settings.ts'

import { BROKEN_DIR, dataPath, onReset, readJson, writeJsonAtomic } from './store.ts'
import { resourceChanged } from './page-events.ts'
import { applyServerLang } from './lang.ts'
import { setApiLimits } from './cli/api-slots.ts'
import { setEnabledPlugins } from '../shared/plugins/index.ts'
import { setPanelCliDir } from '../shared/accounts.ts'
import { sameValue } from '../shared/setting-fields/patch.ts'
import {
  dropGoneKeys,
  forgetApiKeys,
  noteKeyChanges,
  openApiKeys,
  reopenLostKeys,
  sealApiKeys,
  shouldReopen,
} from './secrets/api-keys.ts'

// CLI 定义里写 {panelDir} 的配置文件（Pi 的模型表和扩展，ADR 0104 四期）落在面板自己的数据目录，不进 CLI 的目录。
// 放在这里：所有算 CLI 启动参数的地方都先读设置
setPanelCliDir(dataPath('cli-config'))

const FILE = dataPath('settings.json')
let cache: Settings | null = null // 模块状态：缓存，丢了重算
let loading: Promise<Settings> | null = null // 模块状态：缓存，正在读的那一次，读完清掉
onReset(() => {
  cache = null
  loading = null
  forgetApiKeys()
  // 导入、清空数据之后文件换过了：开着的页面重新取
  resourceChanged('settings')
})

/** 已经读过的设置（没读过时 null）：同步的地方用，例如判断等下一句的进程还配不配得上现在的设置 */
export const loadedSettings = () => cache

/**
 * 同时来的几次共用一次读文件：各读各的话，先读完的那个刚改了设置，后读完的又把改之前的内容放回内存，那次改动就丢了
 */
export async function getSettings(): Promise<Settings> {
  if (cache) {
    // 存密钥的文件刚才读不出来（被杀毒软件占着）：再试，不能记着「没有密钥」一直到重启
    if (shouldReopen()) await retryLostKeys()
    return cache
  }
  const mine = (loading ??= load())
  try {
    const s = await mine
    if (loading === mine) cache ??= s
    return cache ?? s
  } finally {
    if (loading === mine) loading = null
  }
}

async function load(): Promise<Settings> {
  const raw = await readJson(FILE)
  if (raw === undefined) return freshSettings()
  // 旧版本存过的 Gemini 协议 / Gemini CLI 必须在 safeParse 之前清掉：协议枚举里已经没有 gemini，
  // 留着会让整份设置被当成损坏文件重置（迁移见 shared/settings.ts）
  const removedDirty = migrateRemovedClis(raw)
  const parsed = Settings.safeParse(raw)
  if (parsed.success) {
    // 供应商的密钥不在这个文件里，从加密存放填进来；文件里还有明文的搬走（见 secrets/api-keys.ts）
    const { settings: s, dirty: keysMoved } = await openApiKeys(parsed.data)
    // 旧设置里各项旧默认值的升级（见 shared/settings.ts）
    const dirty = migrateSettingsDefaults(s) || removedDirty || keysMoved
    // 写回只是把迁移落到文件，失败（只读目录、磁盘满）不能连累读取设置：内存里已经按新值用，
    // 下次启动还会再试一次，幂等
    if (dirty) {
      await writeFile(s).catch((e) =>
        console.warn(`升级过的设置没能写回设置文件，按新的继续运行：${(e as Error).message}`),
      )
    }
    setApiLimits(s.apis)
    setEnabledPlugins(s.plugins)
    return s
  }
  // JSON 没坏但字段不合法（手动改错、旧版本留下的值）：不能让每个依赖设置的接口都一直 500。
  // 备份原文件，按默认设置继续跑，用户可以从备份里找回原来填的内容
  const backup = path.join(BROKEN_DIR, `${path.basename(FILE)}.broken-${Date.now()}`)
  await mkdir(path.dirname(backup), { recursive: true }).catch(() => {})
  await rename(FILE, backup).catch(() => {})
  console.error(`设置文件内容不合法，已备份为 ${backup}，按默认设置处理：${parsed.error.message}`)
  return freshSettings()
}

/**
 * 新装（还没有设置文件）时的设置：所有 CLI 都先不启用，由用户在设置里自己打开要用的。
 * 只写进新装的设置里，已有设置文件里没写 enabled 的 CLI 仍按启用处理，升级上来的用户不受影响
 */
function freshSettings(): Settings {
  const s = defaultSettings()
  return {
    ...s,
    defaultsVersion: SETTINGS_DEFAULTS_VERSION,
    clis: Object.fromEntries(CLIS.map((c) => [c.id, CliSettings.parse({ enabled: false })])),
  }
}

/** 写设置文件：供应商的密钥先放进加密存放，文件里抹空。clis[].env 里可能还有令牌，只让当前用户读写 */
const writeFile = async (s: Settings) => writeJsonAtomic(FILE, await sealApiKeys(s), false, 0o600)

/**
 * 上次解不开的密钥再试一次：解开了就补进内存，不用重启面板（文件刚才被占着、用户把 key 文件放回来了）。
 * 读设置时隔几秒试一次（getSettings），页面来问「哪几家解不开」时马上试
 */
export async function retryLostKeys() {
  const found = await reopenLostKeys()
  if (!cache || !cache.apis.some((a) => !a.apiKey && found[a.id])) return
  cache = { ...cache, apis: cache.apis.map((a) => (a.apiKey ? a : { ...a, apiKey: found[a.id] ?? '' })) }
  resourceChanged('settings')
}

let writing: Promise<void> = Promise.resolve() // 模块状态：排队，丢了没事
let unsent = false // 模块状态：有改动还没通知页面（没写成文件的那次不通知），重启后页面自己会重新取

/**
 * 改设置都走这里：在最新的一份上算出新的一份再存。「读」和「存」之间没有 await，
 * 同时来的几次改动（两个标签页、切换账号、装插件）一个接一个算，谁也不盖掉谁。
 * change 不改传进来的对象；它抛错就什么都不存。返回改之前和改之后的
 */
export async function updateSettings(change: (cur: Settings) => Settings) {
  const read = await getSettings()
  // 等上面这一步的工夫别的改动可能已经存了，以内存里现在的为准
  const prev = cache ?? read
  const saved = await saveSettings(change(prev))
  return { prev, saved }
}

/** 整份换掉，连续保存时串行写。改其中几项用 updateSettings，别自己先读一份再整份存回来 */
export async function saveSettings(s: Settings) {
  // 用户保存过一次就视为已按新版默认值迁移：之后显式选回旧默认值（例如自动压缩的「按 Agent 自己的规则」）
  // 不会再被 getSettings 的迁移改掉
  s.defaultsVersion = SETTINGS_DEFAULTS_VERSION
  if (!cache || !sameValue(cache, s)) unsent = true
  noteKeyChanges(cache, s)
  cache = s
  setEnabledPlugins(s.plugins)
  applyServerLang(s.language, s.browserLang)
  // 并发上限调大或改成不限制：排着的对话和子任务马上放进去，不用等别人释放
  setApiLimits(s.apis)
  const next = writing
    .catch(() => {})
    .then(() => writeFile(s))
    .then(dropGoneKeys)
  writing = next
  await next
  // 开着的页面重新取一次（发起改动的那一页也会收到，内容一样就不动）。
  // 上次没写成、这次原样重试的，内容和内存里的一样，也要通知
  if (unsent) {
    unsent = false
    resourceChanged('settings')
  }
  return s
}
