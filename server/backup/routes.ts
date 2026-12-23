/** 数据版本和升级前的备份：页面顶部的「数据比程序新」提示、设置 →「数据」里把换下来的数据换回来。挂在 /data 下（server/data.ts） */
import path from 'node:path'
import { Hono, type Context } from 'hono'
import { dataContract } from '../../shared/api-contract/data.ts'
import type { DataVersionState } from '../../shared/data.ts'
import { t } from '../../shared/i18n.ts'
import { DATA_VERSION } from '../migrations/index.ts'
import { readDataVersion } from '../migrations/version-file.ts'
import { DATA_DIR } from '../store.ts'
import { ImportError, lockData } from './import.ts'
import { dataGap, restoreKept, restoreSnapshot, snapshotInfo } from './restore.ts'
import { BACKUP_ROOT, listSnapshots } from './snapshot.ts'

export function versionRoutes(deps: { running: () => string }) {
  const swap = async (c: Context, fn: () => Promise<string>) => {
    const busy = deps.running()
    if (busy) return c.json({ error: busy }, 409)
    try {
      return c.json({ ok: true, dir: await lockData(fn) })
    } catch (e) {
      if (!(e instanceof ImportError)) throw e
      return c.json({ error: e.message }, e.status)
    }
  }
  return new Hono()
    .get('/version', async (c) => {
      const file = await readDataVersion()
      const gap = await dataGap(DATA_VERSION)
      const app = file.history.filter((h) => h.version === file.version).at(-1)?.app
      return c.json({
        version: file.version,
        program: DATA_VERSION,
        ...(gap ? { newer: { ...gap, ...(app ? { app } : {}) } } : {}),
        backups: (await listSnapshots()).map(snapshotInfo),
        dir: path.join(DATA_DIR, BACKUP_ROOT),
      } satisfies DataVersionState)
    })
    .post('/restore', async (c) => {
      const p = dataContract.restore.body.safeParse(await c.req.json().catch(() => null))
      if (!p.success) return c.json({ error: t('没说要还原哪一份备份') }, 400)
      return swap(c, () => restoreSnapshot(p.data.id, 'restore', { blocked: deps.running }))
    })
    .post('/imports/restore', async (c) => {
      const p = dataContract.importsRestore.body.safeParse(await c.req.json().catch(() => null))
      if (!p.success) return c.json({ error: t('没说要换回哪一份数据') }, 400)
      return swap(c, () => restoreKept(p.data.dir, { blocked: deps.running }))
    })
}
