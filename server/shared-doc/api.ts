/** 给面板外 Agent 读的 AGENTS.md 的路由（契约 shared/api-contract/shared-doc.ts，ADR 0108） */
import { Hono } from 'hono'
import { z } from 'zod'
import { sharedDocContract as K } from '../../shared/api-contract/shared-doc.ts'
import { saveSharedDoc, writeSharedDoc } from './index.ts'

export function sharedDocApi() {
  return new Hono()
    .get('/', async (c) => c.json(await writeSharedDoc()))
    .put('/', async (c) => {
      const p = K.save.body.safeParse(await c.req.json().catch(() => ({})))
      if (!p.success) return c.json({ error: z.prettifyError(p.error) }, 400)
      return c.json(await saveSharedDoc(p.data))
    })
}
