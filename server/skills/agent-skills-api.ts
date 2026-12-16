/** 「安装到 Agent」「整理 Agent 目录」的路由（契约 shared/api-contract/agent-skills.ts，ADR 0100） */
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { agentSkillsContract as K } from '../../shared/api-contract/agent-skills.ts'
import { entries } from '../bundled-skills.ts'
import { cleanupReport, cleanupSeen } from '../cli/outside-cleanup.ts'
import { runAgentCleanup, scanAgentDirs } from './agent-cleanup.ts'
import {
  agentSkillRows,
  agentTargets,
  installToAgent,
  portabilityOfEntry,
  uninstallFromAgent,
} from './agent-install.ts'

const guard = (fn: (c: Context) => Promise<Response>) => async (c: Context) => {
  try {
    return await fn(c)
  } catch (e) {
    return c.json({ error: (e as Error).message }, 400)
  }
}

async function body<S extends z.ZodType>(c: Context, schema: S): Promise<z.output<S>> {
  const p = schema.safeParse(await c.req.json().catch(() => ({})))
  if (!p.success) throw new Error(z.prettifyError(p.error))
  return p.data
}

export function agentSkillsApi() {
  return new Hono()
    .get(
      '/agent-skills/:name',
      guard(async (c) => {
        const name = c.req.param('name') ?? ''
        const e = (await entries()).find((x) => x.name === name)
        if (!e) throw new Error(`没有自带的 Skill「${name}」`)
        return c.json({
          targets: await agentTargets(),
          rows: await agentSkillRows(name),
          portability: portabilityOfEntry(e),
        })
      }),
    )
    .post(
      '/agent-skills/install',
      guard(async (c) => c.json(await installToAgent(await body(c, K.install.body)))),
    )
    .post(
      '/agent-skills/uninstall',
      guard(async (c) => {
        await uninstallFromAgent(await body(c, K.uninstall.body))
        return c.json({ ok: true as const })
      }),
    )
    .get(
      '/agent-dirs',
      guard(async (c) => c.json({ findings: await scanAgentDirs() })),
    )
    .get(
      '/outside-cleanup',
      guard(async (c) => c.json({ items: await cleanupReport() })),
    )
    .post(
      '/outside-cleanup/seen',
      guard(async (c) => {
        await cleanupSeen()
        return c.json({ ok: true as const })
      }),
    )
    .post(
      '/agent-dirs/cleanup',
      guard(async (c) => c.json(await runAgentCleanup((await body(c, K.cleanup.body)).remove))),
    )
}
