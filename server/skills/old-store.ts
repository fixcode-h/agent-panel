/**
 * 清掉以前的复制品（用户 2026-12-16：自带技能不再复制到别处，原地读随包的那份）。
 *
 * 2026-12-16 之前面板把自带和插件技能复制到数据目录 bundled-skills/<名字>/ 再用。现在这个目录没人读了，启动时清一次：
 * - 和这一版一样、或者和面板当初装进去的那份指纹一样（没人改过）：直接删
 * - 已经下线的技能的旧副本：按登记的旧版指纹删
 * - 其余的（用户改过的、认不出来的）：整份挪进回收站 trash/bundled-skills/，30 天内能找回，界面提示一次
 * 清完目录就没了，之后每次启动只是看一眼目录在不在
 */
import { existsSync } from 'node:fs'
import { readdir, rm } from 'node:fs/promises'
import path from 'node:path'
import type { CleanupItem } from '../../shared/cli/outside-cleanup.ts'
import { oldBundledStore, readTree, retireBundled, type Entry } from '../bundled-skills.ts'
import { noteCleanup } from '../cli/outside-cleanup.ts'
import { log } from '../log.ts'
import { treeHash, untouchedHash } from './installed-record.ts'
import { moveToTrash } from './trash.ts'

export async function cleanupOldStore(all: Entry[]) {
  const root = oldBundledStore()
  if (!existsSync(root)) return { removed: [] as string[], trashed: [] as string[] }
  const removed = await retireBundled(root)
  const trashed: string[] = []
  const moved: CleanupItem[] = []
  for (const d of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    const dir = path.join(root, d.name)
    if (!d.isDirectory()) {
      await rm(dir, { force: true })
      continue
    }
    const found = await readTree(dir)
    const e = all.find((x) => x.name === d.name)
    const same = !!e && found.length === e.files.size && found.every(([rel, buf]) => e.files.get(rel)?.equals(buf))
    if (!found.length || same || untouchedHash(d.name, treeHash(found))) {
      await rm(dir, { recursive: true, force: true })
      removed.push(d.name)
    } else {
      moved.push({ kind: 'skill-copy', path: await moveToTrash(dir, 'bundled-skills'), result: 'trashed' })
      trashed.push(d.name)
    }
  }
  await rm(root, { recursive: true, force: true })
  await noteCleanup(moved)
  log.info('skills', '清掉了以前复制到数据目录的自带技能', { removed: removed.length, trashed })
  return { removed, trashed }
}
