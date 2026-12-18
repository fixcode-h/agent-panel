import { pluginsContract as P, type InstallPreview } from '@shared/api-contract/plugins'
import { t } from '@shared/i18n'
import { call } from '@/lib/api/call'
import { trackedFetch } from '@/lib/connection'

/** 插件接口（server/plugins/api.ts）：装、删、开关、参数、市场 */

export type { InstallPreview, KeptItem, MarketEntry, MarketResult, RemovalPreview } from '@shared/api-contract/plugins'

export const pluginApi = {
  /** 插件市场：先给服务端的缓存，refresh 才去 GitHub 重读；cacheOnly 没缓存也不读；不传 repo 用最后用的市场仓库 */
  market: (opts: { repo?: string; refresh?: boolean; cacheOnly?: boolean } = {}) =>
    call(P.market, {
      query: { repo: opts.repo, refresh: opts.refresh ? 1 : undefined, cached: opts.cacheOnly ? 1 : undefined },
    }),
  /** 从 GitHub 装的插件和上游比版本 */
  updates: (refresh = false) => call(P.updates, { query: { refresh: refresh ? 1 : undefined } }),
  fromGithub: (input: { repo: string; id?: string; ref?: string; path?: string }) =>
    call(P.fromGithub, { body: input }),
  fromDir: (dir: string) => call(P.fromDir, { body: { dir } }),
  /** zip 原样作为请求体上传，文件名放在地址里 */
  fromZip: async (file: File): Promise<InstallPreview> => {
    const res = await trackedFetch(`/api/plugins/install/zip?name=${encodeURIComponent(file.name)}`, {
      method: 'POST',
      // 只放行 octet-stream 的原始请求体（server/http-guards.ts）：它不是简单请求，跨站发不过来
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file,
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(body.error ?? t('请求失败（{status}）', { status: res.status }))
    return body
  },
  confirm: (token: string) => call(P.confirm, { body: { token } }),
  update: (id: string, patch: { enabled?: boolean; config?: Record<string, string | number | boolean> }) =>
    call(P.update, { params: { id }, body: patch }),
  remove: (id: string) => call(P.remove, { params: { id } }),
  rollback: (id: string) => call(P.rollback, { params: { id }, body: {} }),
  removal: (id: string) => call(P.removal, { params: { id } }),
  status: (id: string) => call(P.status, { params: { id } }),
}
