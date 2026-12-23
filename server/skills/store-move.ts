/**
 * 一次性清理（ADR 0083）：更早的版本把自带技能装在 ~/.agents/skills/<名字>，Codex、Pi、Command Code 会自己把那里的全部读进去，
 * 用户在面板外用 CLI 时也会看到。现在自带技能原地读随包的那份（server/bundled-skills.ts），那里的旧副本要拿掉。
 *
 * 启动同步技能时做一次，做完记一个标记文件，之后不再看：
 * - 和面板装进去的一模一样（和这一版一样，或者和安装记录的指纹一样）：从 ~/.agents/skills 删掉；
 * - 用户改过的：那是用户的内容，原样留着，日志里写一笔（「整理 Agent 目录」里能看到、能移走）；
 * - 用户点「装到 Agent」装给 Codex 的（账上有）：也在这个目录里，不是旧版本留下的，不动。
 * 「部署」放在 ~/.agents/skills/<分类>/<名字> 的由「整理 Agent 目录」处理。下线技能的旧副本照旧按指纹清（retireBundled）。
 * 新装的数据目录不清（skipLegacyMove）：账是空的，那里有的是谁放的说不清
 */
import { existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { log } from '../log.ts'
import { dataPath, writeJsonAtomic } from '../store.ts'
import { legacySharedRoot, readTree, retireBundled, type Entry } from '../bundled-skills.ts'
import { isRecorded } from './agent-install.ts'
import { treeHash, untouchedHash } from './installed-record.ts'

const MARK = () => dataPath('config/bundled-skills-moved.json')

/** 旧副本没被人改过：和这一版完全一样，或者和面板当初装进去的那份（或登记过的发布版）指纹一样 */
async function untouched(e: Entry, dir: string) {
  const found = await readTree(dir)
  const same = found.length === e.files.size && found.every(([rel, buf]) => e.files.get(rel)?.equals(buf))
  if (same) return true
  return untouchedHash(e.name, treeHash(found))
}

/**
 * 新装的数据目录：没有更早的版本用过它，直接记成清过了。同一台电脑换成空的数据目录时，用户以前点「装到 Agent」装给 Codex 的
 * 也在那个目录里，这时账还是空的（导入自己的备份才接回来，installsStillHere），照清就把用户装的删了，导入时也对不上
 */
export const skipLegacyMove = () => writeJsonAtomic(MARK(), { at: new Date().toISOString(), moved: [], kept: [] })

export async function moveFromLegacyRoot(list: Entry[]) {
  if (existsSync(MARK())) return
  const legacy = legacySharedRoot()
  const moved: string[] = []
  const kept: string[] = []
  try {
    await retireBundled(legacy)
    for (const e of list) {
      const from = path.join(legacy, e.name)
      if (!existsSync(path.join(from, 'SKILL.md')) || (await isRecorded(from))) continue
      if (await untouched(e, from)) {
        await rm(from, { recursive: true, force: true })
        moved.push(e.name)
      } else kept.push(e.name)
    }
    await writeJsonAtomic(MARK(), { at: new Date().toISOString(), moved, kept })
    if (moved.length || kept.length) log.info('skills', '清掉了以前装在 ~/.agents/skills 的自带 Skill', { moved, kept })
  } catch (err) {
    // 清不动（权限、占用）下次再试：不写标记，执行照常（面板读随包的那份）
    log.warn('skills', `清理 ~/.agents/skills 里的自带 Skill 失败：${(err as Error).message}`)
  }
}
