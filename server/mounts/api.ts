/** 「挂载到 Agent」的路由（契约 shared/api-contract/mounts.ts，ADR 0108、0113）：改完都回整份新状态 */
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { mountsContract as K } from '../../shared/api-contract/mounts.ts'
import { mountAgent, mountsState, setCategory, setPicks, unmountAgent, unmountAll } from './index.ts'

const guard = (fn: (c: Context) => Promise<void>) => async (c: Context) => {
  try {
    await fn(c)
    return c.json(await mountsState())
  } catch (e) {
    return c.json({ error: (e as Error).message }, 400)
  }
}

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
}
