/** 「挂载到 Agent」的路由（契约 shared/api-contract/mounts.ts，ADR 0108） */
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { mountsContract as K } from '../../shared/api-contract/mounts.ts'
import { mountAgent, mountRows, unmountAgent, unmountAll } from './index.ts'

const guard = (fn: (c: Context) => Promise<void>) => async (c: Context) => {
  try {
    await fn(c)
    return c.json({ rows: await mountRows() })
  } catch (e) {
    return c.json({ error: (e as Error).message }, 400)
  }
}

async function body(c: Context) {
  const p = K.mount.body.safeParse(await c.req.json().catch(() => ({})))
  if (!p.success) throw new Error(z.prettifyError(p.error))
  return p.data
}

export function mountsApi() {
  return new Hono()
    .get('/', async (c) => c.json({ rows: await mountRows() }))
    .post(
      '/mount',
      guard(async (c) => {
        const b = await body(c)
        await mountAgent(b.cli, b.force)
      }),
    )
    .post(
      '/unmount',
      guard(async (c) => {
        const b = await body(c)
        await unmountAgent(b.cli, b.force)
      }),
    )
    .post(
      '/unmount-all',
      guard(async () => unmountAll()),
    )
}
