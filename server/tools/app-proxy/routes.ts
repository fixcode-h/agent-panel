/**
 * 小工具「程序走代理」的接口（契约 shared/api-contract/tools.ts 的 appProxy*）。
 * 出错回 400 + 中文原因（页面原样显示）；订阅地址、密码只收不回，也不写进日志。
 */
import { Hono, type Context } from 'hono'
import { t } from '../../../shared/i18n.ts'
import { toolsContract as C } from '../../../shared/api-contract/tools.ts'
import { log } from '../../log.ts'
import * as A from './actions.ts'
import { candidates, iconsOf } from './apps.ts'
import { lookFiles } from './files.ts'
import { unwatchLive, watchLive } from './live.ts'
import { cancelJob, clearJob, overview } from './state.ts'

interface Schema<T> {
  safeParse: (v: unknown) => { success: true; data: T } | { success: false }
}

export function appProxyApi() {
  const app = new Hono()
  const fail = (c: Context, e: unknown) => {
    const msg = (e as Error).message || String(e)
    log.warn('app-proxy', '操作失败', { path: c.req.routePath, error: msg })
    return c.json({ error: msg }, 400)
  }
  /** 改东西的接口都一样：校验、做、回整份概览 */
  const act = <T>(
    e: { method: string; path: string; body?: Schema<T> },
    fn: (body: T, id: string) => Promise<unknown> | void,
  ) =>
    app.on(e.method, e.path, async (c) => {
      let data = {} as T
      if (e.body) {
        const p = e.body.safeParse(await c.req.json().catch(() => null))
        if (!p.success) return c.json({ error: t('填的内容不对，检查一下') }, 400)
        data = p.data
      }
      try {
        await fn(data, c.req.param('id') ?? '')
        return c.json(await overview())
      } catch (err) {
        return fail(c, err)
      }
    })

  app.get(C.appProxy.path, async (c) => {
    // 打开页面时顺便看一眼：接管组件被人停了、代理软件刚开起来
    void A.refreshCapture()
      .then(() => A.lookLocalProxies(60_000))
      .then(() => lookFiles(60_000))
      .catch((e: Error) => log.warn('app-proxy', '查状态出错', { error: e.message }))
    return c.json(await overview())
  })
  act(C.appProxyPatch, (b) => A.patchMain(b))
  act(C.appProxyInstall, () => A.install())
  act(C.appProxyUninstall, () => A.uninstall())
  act(C.appProxyCancelJob, () => cancelJob())
  act(C.appProxyClearJob, () => clearJob())

  app.get(C.appProxyApps.path, async (c) => c.json(await candidates()))
  app.post(C.appProxyIcons.path, async (c) => {
    const p = C.appProxyIcons.body.safeParse(await c.req.json().catch(() => null))
    if (!p.success) return c.json({ error: t('填的内容不对，检查一下') }, 400)
    return c.json(await iconsOf(p.data.files))
  })
  act(C.appProxyAddPrograms, (b) => A.addPrograms(b))
  act(C.appProxyPatchProgram, (b, id) => A.patchProgram(id, b))
  act(C.appProxyCut, (b, id) => A.cut(id, b.conn))
  act(C.appProxyReveal, (_b, id) => A.revealProgram(id))
  act(C.appProxyIgnore, (b) => A.ignoreStrays(b.exes))
  act(C.appProxyClear, (b) => A.clearRecords(b))
  act(C.appProxyLogs, () => A.openLogs())
  act(C.appProxyOpenProxySettings, () => A.openProxySettings())
  act(C.appProxyRemoveProgram, (_b, id) => A.removeProgram(id))

  act(C.appProxyAddSub, (b) => A.createSub(b.url, b.name))
  act(C.appProxyAddStatic, (b) => A.createStatic(b))
  app.post(C.appProxyProbe.path, async (c) => {
    const p = C.appProxyProbe.body.safeParse(await c.req.json().catch(() => null))
    if (!p.success) return c.json({ error: t('填的内容不对，检查一下') }, 400)
    try {
      return c.json(await A.probe(p.data.draft, p.data.id))
    } catch (e) {
      return fail(c, e)
    }
  })
  act(C.appProxyPatchProxy, (b, id) => A.patchProxy(id, b))
  act(C.appProxyRemoveProxy, (_b, id) => A.removeProxy(id))
  act(C.appProxyCheck, (b, id) => A.checkNow(id, b.node))
  act(C.appProxyRefreshSub, (_b, id) => A.refreshSub(id))

  app.post(C.appProxyLive.path, async (c) => {
    const p = C.appProxyLive.body.safeParse(await c.req.json().catch(() => null))
    if (!p.success) return c.json({ error: t('填的内容不对，检查一下') }, 400)
    if (!p.data.on) unwatchLive(p.data.conn)
    return c.json(p.data.on ? watchLive(p.data.conn) : { conns: [], closed: [], blocked: [] })
  })
  return app
}
