import { useSyncExternalStore } from 'react'
import { apiProtocols, modelsForProtocols, type ApiConfig } from '@shared/accounts'
import { apiBaseUrl } from '@shared/cli/api-vendors'
import { t } from '@shared/i18n'
import { maskedTail } from '@shared/setting-fields/secrets'
import { api } from '@/lib/api'
import { local } from '@/lib/prefs'
import { needsKey } from './provider-ops'

/**
 * 供应商卡片上的状态点：上一次连它的结果记在本机（测试连接、读模型、加的时候都会记），
 * 打开设置时不自己去连一遍——每家发一次请求又慢又可能花钱。地址、密钥改过之后，旧结果就不算数了
 */
const KEY = 'provider:test:'
interface Tested {
  ok: boolean
  message: string
  sig: string
}
const listeners = new Set<() => void>()

/** 连接相关的几项；密钥只看末四位：存好以后页面上只有末四位，和刚填的原文要比得上 */
const sigOf = (a: ApiConfig) =>
  JSON.stringify([a.protocol, apiBaseUrl(a), a.endpoints, maskedTail(a.apiKey) || a.apiKey.slice(-4), a.authHeader])

export function rememberTest(a: ApiConfig, r: { ok: boolean; message: string }) {
  local.setJson(KEY + a.id, { ...r, sig: sigOf(a) } satisfies Tested)
  listeners.forEach((f) => f())
}

export function useLastTest(a: ApiConfig): Tested | undefined {
  const raw = useSyncExternalStore(
    (f) => {
      listeners.add(f)
      return () => void listeners.delete(f)
    },
    () => local.get(KEY + a.id) ?? '',
  )
  if (!raw) return undefined
  const saved = local.json<Tested | null>(KEY + a.id, null)
  return saved?.sig === sigOf(a) ? saved : undefined
}

export interface ProviderState {
  tone: 'ok' | 'bad' | 'warn' | 'idle'
  text: string
  /** 报错原文 */
  detail?: string
}

const BAD_KEY = /\b40[13]\b|unauthori[sz]ed|invalid.{0,20}(api.?)?key|authentication/i

/** 卡片上写的状态：先看配没配全，再看上一次连它的结果 */
export function providerState(a: ApiConfig, lost: boolean, last?: Tested): ProviderState {
  if (lost && !a.apiKey) return { tone: 'bad', text: t('密钥解不开了，请重新填') }
  if (!a.apiKey && needsKey(a)) return { tone: 'warn', text: t('还没填密钥') }
  if (last && !last.ok)
    return { tone: 'bad', text: BAD_KEY.test(last.message) ? t('密钥不对') : t('连不上'), detail: last.message }
  if (!a.models.length) return { tone: 'warn', text: t('还没有模型') }
  return last ? { tone: 'ok', text: t('可用') } : { tone: 'idle', text: t('没测过') }
}

/** 从接口读模型列表：只留勾选的协议能用的；结果记到状态点上，失败照样抛给调用方显示 */
export async function readModels(a: ApiConfig): Promise<string[]> {
  try {
    const { models } = await api.apiModels(a)
    const list = modelsForProtocols(models, apiProtocols(a))
    rememberTest(a, { ok: true, message: t('连接可用，读到 {n} 个模型', { n: list.length }) })
    return list
  } catch (e) {
    rememberTest(a, { ok: false, message: (e as Error).message })
    throw e
  }
}

/** 卡片展开还是收起，按供应商记在本机；刚加的一家没读到模型时直接展开（AddProvider） */
const FOLD = 'provider:open:'
export const cardOpen = (id: string) => local.get(FOLD + id) === 'open'
export const setCardOpen = (id: string, open: boolean) => local.set(FOLD + id, open ? 'open' : 'closed')
