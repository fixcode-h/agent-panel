/**
 * 以前用「安装到 Agent」装过的同名技能（ADR 0113）：装的那份和挂载带过去的会同时出现在 Agent 的技能列表里，两条一样的。
 * 没改过的在挂载时移进回收站；改过的、用户自己放的留着不动，由 ./picks.ts 把这一个标成用不了、不挂。
 * 只看这个 Agent 会读的用户级技能目录，项目里的不管（项目自己带的盖过全局的本来就是对的）
 */
import { existsSync } from 'node:fs'
import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'
import { getCli } from '../../shared/clis.ts'
import type { MountConflict } from '../../shared/mounts/schema.ts'
import { readDirsOf } from '../../shared/skills/agent-dirs.ts'
import { entries, type Entry } from '../bundled-skills.ts'
import { expandHome } from '../cli/extras.ts'
import { noteOutside, outsideScope } from '../cli/outside.ts'
import { log } from '../log.ts'
import { dropEmptyCategory, isPanelCopy, skillDirsIn } from '../skills/agent-cleanup.ts'
import { dirHash, forgetInstall, recordedInstalls } from '../skills/agent-install.ts'
import { moveToTrash } from '../skills/trash.ts'
import { mountRoot } from './dir/paths.ts'

const slash = (p: string) => p.replaceAll('\\', '/')

/** 面板自己挂上去的那一份（指到挂载目录的链接）不是冲突 */
async function isOurs(dir: string) {
  const [real, root] = await Promise.all([dir, mountRoot()].map((p) => realpath(p).catch(() => path.resolve(p))))
  return real === root || real!.startsWith(root! + path.sep)
}

/**
 * 没人动过：和记账时一样，或者和面板发过的某一版一样（以前面板直接放的没有记账）。
 * 链接不算：面板装出去的都是实打实的一份，链接是用户自己建的（多半指到他在改的那份），内容正好一样也留着
 */
async function untouched(dir: string, e: Entry | undefined) {
  if ((await lstat(dir)).isSymbolicLink()) return false
  const recs = (await recordedInstalls()).filter((r) => path.resolve(r.dir) === path.resolve(dir))
  if (recs.length) {
    const now = await dirHash(dir)
    if (recs.some((r) => r.hash === now)) return true
  }
  return !!e && isPanelCopy(e, dir)
}

/** 这些技能里，这个 Agent 自己的技能目录已经有同名的那些 */
export async function installConflicts(cli: string, skills: readonly string[]): Promise<MountConflict[]> {
  const def = getCli(cli)
  if (!def) return []
  const byName = new Map((await entries()).map((e) => [e.name, e]))
  const out: MountConflict[] = []
  for (const root of new Set(readDirsOf(def).map((d) => path.resolve(expandHome(d)))))
    for (const skill of skills) {
      const e = byName.get(skill)
      for (const dir of skillDirsIn(root, skill, e?.category)) {
        if (!existsSync(path.join(dir, 'SKILL.md')) || (await isOurs(dir))) continue
        out.push({ skill, path: slash(dir), state: (await untouched(dir, e)) ? 'same' : 'changed' })
      }
    }
  return out
}

/**
 * 把没改过的那些移进回收站，忘掉安装记录。移之前再认一遍：列出来到点下挂载之间用户可能刚改过，改过的不动。
 * 移不走（被占着、没权限）的记一条日志、别的照常：最多是多出一条一样的技能，不值得让挂载整个失败
 */
export async function clearSame(cli: string, conflicts: readonly MountConflict[]): Promise<void> {
  const still = new Set(
    (await installConflicts(cli, [...new Set(conflicts.map((c) => c.skill))]))
      .filter((c) => c.state === 'same')
      .map((c) => c.path),
  )
  for (const c of conflicts) {
    if (c.state !== 'same' || !still.has(c.path)) continue
    try {
      await outsideScope(cli, 'skill-install', async () => {
        await noteOutside(c.path)
        await moveToTrash(c.path, 'agent-skills')
      })
      await dropEmptyCategory(path.dirname(c.path))
      // 同一个目录几个 Agent 共读时可能各记了一笔：目录已经不在了，都忘掉
      for (const r of await recordedInstalls())
        if (path.resolve(r.dir) === path.resolve(c.path)) await forgetInstall({ skill: r.skill, agent: r.agent })
      log.info('mounts', `已经挂载，以前装的那份移进回收站：${c.skill}`, { cli, dir: c.path })
    } catch (e) {
      log.warn('mounts', `以前装的那份没能移走：${c.skill}`, { cli, dir: c.path, error: (e as Error).message })
    }
  }
}
