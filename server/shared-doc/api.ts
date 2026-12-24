/** 给面板外 Agent 的通用约定的路由（契约 shared/api-contract/shared-doc.ts，ADR 0108、0113） */
import { Hono } from 'hono'
import { z } from 'zod'
import { sharedDocContract as K } from '../../shared/api-contract/shared-doc.ts'
import { refreshMounts } from '../mounts/index.ts'
import { saveSharedDoc, sharedDocState } from './index.ts'

export function sharedDocApi() {
  return new Hono()
    .get('/', async (c) => c.json(await sharedDocState()))
    .put('/', async (c) => {
      const p = K.save.body.safeParse(await c.req.json().catch(() => ({})))
      if (!p.success) return c.json({ error: z.prettifyError(p.error) }, 400)
      const state = await saveSharedDoc(p.data)
      // 挂着的 Agent 新开的会话就要读到：等换好再回
      await refreshMounts()
      return c.json(state)
    })
}
