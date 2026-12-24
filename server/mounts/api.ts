/**
 * 「挂载到 Agent」的路由（契约 shared/api-contract/mounts.ts，ADR 0108、0113、0114）：挂载、勾选改完都回整份新状态；
 * 「外面能做什么」、开机自动启动、一起用的工具、项目 AGENTS.md 里的指路回自己那一份
 */
import { Hono, type Context, type MiddlewareHandler } from 'hono'
import { z } from 'zod'
import { mountsContract as K } from '../../shared/api-contract/mounts.ts'
import { t } from '../../shared/i18n.ts'
import { autostartState, setAutostart } from '../autostart/index.ts'
import { permRows, setLevel } from '../external/perms.ts'
import { fromPanelPage } from '../http-guards.ts'
import { resourceChanged } from '../page-events.ts'
import { companionsState, setCompanion } from './companions.ts'
import { mountAgent, mountsState, setCategory, setPicks, unmountAgent, unmountAll } from './index.ts'
import { projectGuide, setProjectGuide } from './project-guide.ts'

/** 做完返回什么；出错回 400 和原因 */
const reply = (fn: (c: Context) => Promise<object>) => async (c: Context) => {
  try {
    return c.json(await fn(c))
  } catch (e) {
    return c.json({ error: (e as Error).message }, 400)
  }
}

const guard = (fn: (c: Context) => Promise<void>) =>
  reply(async (c) => {
    await fn(c)
    return mountsState()
  })

/** 只有用户在页面上点才能改的 */
const fromPage: MiddlewareHandler = async (c, next) => {
  if (!fromPanelPage(c)) return c.json({ error: t('这一项只能在面板的页面里改') }, 403)
  return next()
}

const perms = async () => ({ rows: await permRows() })

async function body<S extends z.ZodType>(c: Context, schema: S): Promise<z.output<S>> {
  const p = schema.safeParse(await c.req.json().catch(() => ({})))
  if (!p.success) throw new Error(z.prettifyError(p.error))
  return p.data
}

export function mountsApi() {
  return new Hono()
    .get(
      '/',
      guard(async () => {}),
    )
    .put(
      '/picks',
      guard(async (c) => {
        const { cli, ...change } = await body(c, K.picks.body)
        await setPicks(cli, change)
      }),
    )
    .put(
      '/category',
      guard(async (c) => {
        const b = await body(c, K.category.body)
        await setCategory(b.id, b.category)
      }),
    )
    .post(
      '/mount',
      guard(async (c) => {
        const b = await body(c, K.mount.body)
        await mountAgent(b.cli, { force: b.force, picks: b.picks })
      }),
    )
    .post(
      '/unmount',
      guard(async (c) => {
        const b = await body(c, K.unmount.body)
        await unmountAgent(b.cli, { force: b.force })
      }),
    )
    .post(
      '/unmount-all',
      guard(async () => unmountAll()),
    )
    .get('/perms', reply(perms))
    .put(
      '/perms',
      fromPage,
      reply(async (c) => {
        const b = await body(c, K.setPerm.body)
        await setLevel(b.id, b.level)
        // 挂载页「挂什么」里写着每组有哪些工具，「不许」的那些不算：一起重取
        resourceChanged('mounts')
        return perms()
      }),
    )
    .get('/autostart', reply(autostartState))
    .put(
      '/autostart',
      fromPage,
      reply(async (c) => setAutostart((await body(c, K.setAutostart.body)).on)),
    )
    .get('/companions', reply(companionsState))
    .post(
      '/companions',
      reply(async (c) => setCompanion(await body(c, K.setCompanion.body))),
    )
    .get(
      '/project-guide',
      reply((c) => projectGuide(c.req.query('projectId') ?? '')),
    )
    .post(
      '/project-guide',
      reply(async (c) => {
        const b = await body(c, K.setProjectGuide.body)
        return setProjectGuide(b.projectId, b.on, { force: b.force })
      }),
    )
}
