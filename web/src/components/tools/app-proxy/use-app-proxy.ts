import { useEffect, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import type {
  AppProxyConfig,
  AppProxyLive,
  AppProxyOverview,
  ClearRecords,
  PatchProgram,
  PatchProxy,
} from '@shared/tools/app-proxy/schema'
import { online } from '@shared/tools/app-proxy/status'
import { call } from '@/lib/api/call'
import { useResource } from '@/lib/api/use-resource'
import { onPageConn, pageConn, subscribePage } from '@/lib/live/page-stream'
import { toast } from '@/lib/toast'
import type { ToolBadge } from '../registry'

const useOverview = () =>
  useResource(() => call(C.appProxy), {
    push: { event: 'app-proxy', take: (p: { overview: AppProxyOverview }) => p.overview },
  })

/**
 * 小工具「程序走代理」页面的状态：服务端整份推过来，不轮询。
 * 每个动作的接口都返回新的整份，直接换上
 */
export function useAppProxy() {
  const res = useOverview()
  /** 正在跑的动作名：对应的按钮转成不可点，防止连点两次 */
  const [busy, setBusy] = useState<string[]>([])
  // 开关可以连着拨：只认最后一次的返回，免得前一次的旧状态把开关弹回去
  const last = useRef(0)

  /** 跑一个动作并换上返回的状态；出错返回 undefined，原因弹提示，给了 onError 就交给它（表单写在输入框下面） */
  const run = async (name: string, fn: () => Promise<AppProxyOverview>, onError?: (msg: string) => void) => {
    setBusy((b) => [...b, name])
    const n = ++last.current
    try {
      const o = await fn()
      if (n === last.current) res.set(o)
      return o
    } catch (e) {
      const msg = (e as Error).message
      if (onError) onError(msg)
      else toast.error(msg)
      if (n === last.current) void res.reload()
      return undefined
    } finally {
      setBusy((b) => b.filter((x) => x !== name))
    }
  }

  /** 拨开关：先在页面上拨过去再发请求，手感才跟得上；失败时换回服务端的 */
  const flip = (change: (c: AppProxyConfig) => AppProxyConfig, fn: () => Promise<AppProxyOverview>) => {
    const { data } = res
    if (data) res.set({ ...data, config: change(data.config) })
    return run('flip', fn)
  }

  return { data: res.data, error: res.error, busy, run, flip }
}
export type AppProxyPage = ReturnType<typeof useAppProxy>

/** 各处共用的几个动作：按钮在程序、代理、提醒里都有，写在一处 */
export function pageActions({ run, flip }: AppProxyPage) {
  return {
    main: (on: boolean) =>
      flip(
        (c) => ({ ...c, on }),
        () => call(C.appProxyPatch, { body: { on } }),
      ),
    program: (id: string, enabled: boolean) =>
      flip(
        (c) => ({ ...c, programs: c.programs.map((a) => (a.id === id ? { ...a, enabled } : a)) }),
        () => call(C.appProxyPatchProgram, { params: { id }, body: { enabled } }),
      ),
    proxy: (id: string, enabled: boolean) =>
      flip(
        (c) => ({ ...c, proxies: c.proxies.map((p) => (p.id === id ? { ...p, enabled } : p)) }),
        () => call(C.appProxyPatchProxy, { params: { id }, body: { enabled } }),
      ),
    check: (id: string, node = '') =>
      run(`check-${id}`, () => call(C.appProxyCheck, { params: { id }, body: { node } })),
    refresh: (id: string) => run(`refresh-${id}`, () => call(C.appProxyRefreshSub, { params: { id } })),
    patchProgram: (id: string, body: PatchProgram, onError?: (msg: string) => void) =>
      run('patch', () => call(C.appProxyPatchProgram, { params: { id }, body }), onError),
    patchProxy: (id: string, body: PatchProxy, onError?: (msg: string) => void) =>
      run('patch', () => call(C.appProxyPatchProxy, { params: { id }, body }), onError),
    removeProgram: (id: string) => run('remove', () => call(C.appProxyRemoveProgram, { params: { id } })),
    removeProxy: (id: string) => run('remove', () => call(C.appProxyRemoveProxy, { params: { id } })),
    /** 断开现在的连接；conn 给了只断一条 */
    cut: (id: string, conn = '') => run('cut', () => call(C.appProxyCut, { params: { id }, body: { conn } })),
    clear: (id: string, what: ClearRecords['what']) =>
      run('clear', () => call(C.appProxyClear, { body: { id, what } })),
    reveal: (id: string) => run('reveal', () => call(C.appProxyReveal, { params: { id } })),
    ignore: (exes: string[]) => run('ignore', () => call(C.appProxyIgnore, { body: { exes } })),
    logs: () => run('logs', () => call(C.appProxyLogs)),
    proxySettings: () => run('logs', () => call(C.appProxyOpenProxySettings)),
    exit: (id: string) => run('exit', () => call(C.appProxyPatch, { body: { exit: id } })),
    install: () => run('install', () => call(C.appProxyInstall)),
    uninstall: () => run('install', () => call(C.appProxyUninstall)),
    clearJob: () => run('job', () => call(C.appProxyClearJob)),
    cancelJob: () => run('job', () => call(C.appProxyCancelJob)),
  }
}

/** 连接表：打开着程序详情时登记自己，之后一秒一次推过来；离开页面就撤掉，服务端不再向内核要 */
export function useAppProxyLive() {
  const [live, setLive] = useState<AppProxyLive>()
  const [error, setError] = useState('')
  useEffect(() => {
    const stop = subscribePage<{ live: AppProxyLive }>('app-proxy-live', (p) => setLive(p.live))
    // 断线重连后连接换了 id，要重新登记
    const offConn = onPageConn((conn) => {
      call(C.appProxyLive, { body: { conn, on: true } }).then(
        (x) => {
          setLive(x)
          setError('')
        },
        (e: Error) => setError(e.message),
      )
    })
    return () => {
      offConn()
      const conn = pageConn()
      // 页面整个关掉时服务端会随连接一起撤，这里没发成也不要紧
      if (conn) call(C.appProxyLive, { body: { conn, on: false } }).catch(() => undefined)
      stop()
    }
  }, [])
  return { live, error }
}

/** 小工具列表里那一行的现状：几个走着、有没有断的 */
export function useAppProxyBadge(): ToolBadge | null {
  const { data } = useOverview()
  if (!data?.config.programs.length) return null
  const states = data.config.programs.map((a) => data.programs[a.id]?.state ?? 'checking')
  if (states.includes('bare')) return { tone: 'err', text: t('没装接管组件') }
  const down = states.filter((s) => s === 'down' || s === 'core').length
  if (down) return { tone: 'err', text: t('{n} 个走不了代理', { n: down }) }
  if (data.config.programs.some((a) => data.files[a.id]?.missing)) return { tone: 'err', text: t('找不到程序文件') }
  const on = states.filter(online).length
  return on ? { tone: 'ok', text: t('{n} 个走代理', { n: on }) } : { tone: 'idle', text: t('都关着') }
}
