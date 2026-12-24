import { useEffect, useState } from 'react'
import { getCli, type CliDefinition } from '@shared/clis'
import type { CliModels, Settings } from '@shared/schema'
import { t } from '@shared/i18n'
import { api } from './api'

/**
 * 本机 CLI 实际支持的模型：从服务端读一次，所有页面共用。
 * 读到之前（或读取失败时）用 shared/clis.ts 里的内置建议。
 * 账号和 API 方式能用的模型不一样，按「CLI + 登录方式 + 选的 API」分开缓存：
 * 切换方式时直接换成那种方式的列表，不会先显示另一种方式的模型，读过的切回来也不用再等。
 */
export type CliMode = { authMode: 'account' | 'api'; apiId?: string; apiProtocol?: string }
const cache = new Map<string, CliModels>()
const pending = new Map<string, Promise<CliModels>>()
const listeners = new Set<() => void>()
/** 每个 CLI 现在用的登录方式：已保存的设置，设置页里改了还没保存时用正在编辑的 */
const modes = new Map<string, CliMode>()

// 设置还没读到时不知道是哪种方式，按服务端已保存的读，单独存一份
const keyOf = (id: string, mode = modes.get(id)) =>
  !mode
    ? `${id}|saved`
    : mode.authMode === 'api'
      ? `${id}|api|${mode.apiId ?? ''}|${mode.apiProtocol ?? ''}`
      : `${id}|account`

/** 记下 CLI 现在的登录方式；变了时用到模型列表的地方跟着换 */
export function setCliMode(id: string, mode: CliMode) {
  if (keyOf(id) === keyOf(id, mode)) return
  modes.set(id, mode)
  listeners.forEach((f) => f())
}

/** 设置读到或保存后：所有 CLI 的登录方式按设置更新 */
export function setCliModes(settings: Settings) {
  for (const [id, cs] of Object.entries(settings.clis))
    setCliMode(id, { authMode: cs.authMode ?? 'account', apiId: cs.apiId, apiProtocol: cs.apiProtocol })
}

/** 思考强度从低到高的顺序；CLI 返回的顺序不固定 */
const EFFORT_ORDER = ['off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']
export const sortEfforts = <T>(list: T[], id: (x: T) => string) =>
  [...list].sort((a, b) => {
    const i = EFFORT_ORDER.indexOf(id(a))
    const j = EFFORT_ORDER.indexOf(id(b))
    return (i < 0 ? 99 : i) - (j < 0 ? 99 : j)
  })

/** 读模型列表；mode 不给时按 CLI 现在的登录方式 */
export function loadCliModels(id: string, refresh = false, mode = modes.get(id)) {
  const key = keyOf(id, mode)
  if (!refresh && pending.has(key)) return pending.get(key)!
  const p = api
    .cliModels(id, refresh, mode)
    .then((m) => {
      // 要 API 方式的列表、服务端却按账号读的（这个 API 还没保存）：不记，保存后再读
      if (mode?.authMode === 'api' && m.auth !== 'api') return m
      cache.set(key, m)
      listeners.forEach((f) => f())
      return m
    })
    .finally(() => pending.delete(key))
  pending.set(key, p)
  return p
}

/** 存着的登录方式、用的 API 变了：这个页面读过它的列表就重读，没读过的用到时自然会读 */
export function reloadCliModels(id: string, mode: CliMode) {
  if ([...cache.keys(), ...pending.keys()].some((k) => k.startsWith(`${id}|`)))
    void loadCliModels(id, true, mode).catch(() => {})
}

/** 这家供应商的地址、密钥、模型变了：按它读过的列表（对话、角色直接选了这家的）都重读 */
export function reloadProviderModels(apiId: string) {
  for (const key of new Set([...cache.keys(), ...pending.keys()])) {
    const [id, kind, provider, apiProtocol] = key.split('|')
    if (kind === 'api' && provider === apiId)
      void loadCliModels(id, true, { authMode: 'api', apiId, apiProtocol }).catch(() => {})
  }
}

/** 提前读好另一种登录方式的列表，切换时不用等（已经读过的不重读） */
export function preloadCliModels(id: string, mode: CliMode) {
  if (!cache.has(keyOf(id, mode))) loadCliModels(id, false, mode).catch(() => {})
}

/** 哪份列表读到了、换了就重新渲染 */
function useCacheTick() {
  const [, tick] = useState(0)
  useEffect(() => {
    const f = () => tick((n) => n + 1)
    listeners.add(f)
    return () => void listeners.delete(f)
  }, [])
}

/** mode：按指定的登录方式读（这一轮走哪家供应商），不给时按 CLI 自己的设置 */
export function useCliModels(id: string | undefined, mode?: CliMode) {
  useCacheTick()
  const key = id ? keyOf(id, mode) : ''
  useEffect(() => {
    if (id && !cache.has(key)) loadCliModels(id, false, mode).catch(() => {})
    // mode 每次渲染都是新对象，它变没变看 key
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [id, key])
  return id ? cache.get(key) : undefined
}

/** 这几个 CLI 用账号时各有哪些模型（模型选择器的「某某账号」那几组）；没读到的不在里面 */
export function useAccountModels(ids: readonly string[]): Record<string, CliModels> {
  useCacheTick()
  const list = ids.join(' ')
  useEffect(() => {
    for (const id of list.split(' ').filter(Boolean)) preloadCliModels(id, { authMode: 'account' })
  }, [list])
  return Object.fromEntries(
    ids.flatMap((id) => {
      const data = cache.get(keyOf(id, { authMode: 'account' }))
      return data ? [[id, data]] : []
    }),
  )
}

/**
 * 这一轮实际走哪种方式，按它读模型和能选的思考强度：agentRun 定了供应商的用那家，
 * 没定的（undefined）照 CLI 自己的设置
 */
export const runMode = (run: { route: { api?: string; protocol?: string } }): CliMode | undefined =>
  run.route.api === undefined
    ? undefined
    : run.route.api
      ? { authMode: 'api', apiId: run.route.api, apiProtocol: run.route.protocol }
      : { authMode: 'account' }

/** 用读到的模型和思考强度替换内置列表，其余配置不变 */
export function useCliDef(id: string | undefined, mode?: CliMode): CliDefinition | undefined {
  const base = id ? getCli(id) : undefined
  const data = useCliModels(base?.id, mode)
  if (!base || !data) return base
  return {
    ...base,
    apiMode: data.auth === 'api',
    // 真从本机 CLI 读到的才叫「读取」；读不到退回内置建议时叫「内置」，不让人以为这就是账号能用的模型
    modelsRead: data.source === 'cli',
    models: data.models.map((m) => {
      // 下拉里第二行显示的说明：有展示名用展示名，没有用描述
      const label = (m.label !== m.id ? m.label : m.description) ?? ''
      return {
        id: m.id,
        // 看不到图片的模型在说明里写出来：附图给它也是白附
        label: m.images === false ? [label, t('只支持文字')].filter(Boolean).join(' · ') : label,
        isDefault: m.isDefault,
        defaultEffort: m.defaultEffort,
        efforts: m.efforts,
        origin: m.origin,
        fast: m.fast,
      }
    }),
    efforts: sortEfforts(
      data.efforts.length
        ? data.efforts.map((e) => ({ id: e, label: base.efforts.find((x) => x.id === e)?.label ?? e }))
        : base.efforts,
      (e) => e.id,
    ),
  }
}
