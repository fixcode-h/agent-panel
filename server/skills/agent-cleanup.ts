/**
 * 整理 Agent 目录（ADR 0100）：以前的面板把技能直接放进 Agent 自己的目录（~/.agents/skills/<名字>、「部署」放的
 * ~/.agents/skills/<分类>/<名字>），用户在终端里直接用 CLI 时会读到。这里扫出来分三组给用户确认：
 * - clean：面板放的、和面板某一版一模一样 → 默认移走（挪进回收站，30 天内能找回）；
 * - changed：面板放的、和每一版都不同（用户改过）→ 默认保留；
 * - mine：在别的 Agent 目录里、和面板某一版一样的（以前插件页「安装到 Claude Code」装的）→ 算用户装的，转成记账留在原处。
 * 面板认不出来的（用户自己的技能）一概不列、不动。账上的（用户经「安装到 Agent」装的）也不列
 */
import { existsSync } from 'node:fs'
import { readdir, rmdir } from 'node:fs/promises'
import path from 'node:path'
import { CLIS } from '../../shared/clis.ts'
import { readDirsOf, skillDirReaders } from '../../shared/skills/agent-dirs.ts'
import type { AgentDirFinding } from '../../shared/skills/agent-install.ts'
import { entries, isRetiredCopy, legacySharedRoot, readTree, RETIRED_BUNDLED, type Entry } from '../bundled-skills.ts'
import { expandHome } from '../cli/extras.ts'
import { log } from '../log.ts'
import { adoptInstall, agentCopy, isRecorded, portabilityOfEntry } from './agent-install.ts'
import { treeHash, untouchedHash } from './installed-record.ts'
import { moveToTrash } from './trash.ts'

/** 和面板的某一版一样：这一版（原样或装出去的样子）、面板当初装进去的、登记过的发布版 */
export async function isPanelCopy(e: Entry, dir: string) {
  const h = treeHash(await readTree(dir))
  return h === treeHash(e.files) || h === treeHash(agentCopy(e)) || untouchedHash(e.name, h)
}

const slash = (p: string) => p.replaceAll('\\', '/')

/** 一个技能在某个技能目录里可能在哪：平铺的 <名字>，以及「部署」放的 <分类>/<名字>（只在 ~/.agents/skills 下） */
export function skillDirsIn(root: string, name: string, category?: string): string[] {
  const legacy = path.resolve(root) === path.resolve(legacySharedRoot())
  return [path.join(root, name), ...(legacy && category ? [path.join(root, category, name)] : [])]
}

export async function scanAgentDirs(retired = RETIRED_BUNDLED): Promise<AgentDirFinding[]> {
  const all = await entries()
  const legacy = path.resolve(legacySharedRoot())
  // 所有 Agent 会读的用户级目录（不只启用的：终端里直接用的 CLI 不看面板设置），同一个目录只扫一次
  const roots = new Map<string, string>()
  for (const d of CLIS) for (const raw of readDirsOf(d)) roots.set(path.resolve(expandHome(raw)), raw)
  if (!roots.has(legacy)) roots.set(legacy, '~/.agents/skills')
  const out: AgentDirFinding[] = []
  for (const [root, raw] of roots) {
    const readers = skillDirReaders(CLIS, raw)
    const owner = CLIS.find((d) => d.skills.install === raw || d.skills.user[0] === raw)
    for (const e of all) {
      for (const dir of skillDirsIn(root, e.name, e.category)) {
        if (!existsSync(path.join(dir, 'SKILL.md')) || (await isRecorded(dir))) continue
        const level = portabilityOfEntry(e).level
        const same = await isPanelCopy(e, dir)
        if (root === legacy) {
          out.push({ skill: e.name, path: slash(dir), group: same ? 'clean' : 'changed', readers, level })
        } else if (same && owner) {
          out.push({ skill: e.name, path: slash(dir), group: 'mine', readers, agent: owner.id, level })
        }
      }
    }
  }
  // 已经下线的技能以前放进去的副本：没有现在的版本可比，只认和发布过的某一版一模一样的；对不上的说不清是谁的，不列
  for (const [key, versions] of Object.entries(retired)) {
    const dir = path.join(legacy, key)
    if (!existsSync(path.join(dir, 'SKILL.md')) || (await isRecorded(dir))) continue
    if (!(await isRetiredCopy(dir, versions))) continue
    const readers = skillDirReaders(CLIS, roots.get(legacy)!)
    out.push({ skill: path.basename(key), path: slash(dir), group: 'clean', readers, level: 'standalone' })
  }
  return out
}

/** 部署时的分类目录（~/.agents/skills/<分类>/）移空了就一起删掉，免得留一堆空文件夹；有别的东西就不动 */
export async function dropEmptyCategory(dir: string) {
  if (path.resolve(dir) === path.resolve(legacySharedRoot())) return
  if (path.dirname(path.resolve(dir)) !== path.resolve(legacySharedRoot())) return
  if (!(await readdir(dir).catch(() => ['?'])).length) await rmdir(dir).catch(() => {})
}

/** 移走用户选的（只认这次扫出来的 clean / changed），mine 组全部转成记账 */
export async function runAgentCleanup(remove: string[]) {
  const found = await scanAgentDirs()
  const want = new Set(remove.map(slash))
  const removed: string[] = []
  for (const f of found) {
    if (f.group === 'mine') {
      await adoptInstall(f.skill, f.agent!, f.path)
      continue
    }
    if (!want.has(f.path)) continue
    await moveToTrash(f.path, 'agent-skills')
    removed.push(f.path)
    await dropEmptyCategory(path.dirname(f.path))
  }
  const unknown = [...want].filter((p) => !found.some((f) => f.path === p))
  if (unknown.length) log.warn('skills', `这些目录不是面板放的，没动：${unknown.join('、')}`)
  log.info('skills', '整理了 Agent 目录', { removed })
  return { removed, adopted: found.filter((f) => f.group === 'mine').length }
}
