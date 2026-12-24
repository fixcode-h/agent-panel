/**
 * 用户装到 Agent 自己目录里的技能（ADR 0100）下线以后怎么办：换成接替它的那个。
 *
 * 装出去的副本归用户，平时面板不自动更新、不自动卸载（ADR 0104）。下线是例外：技能页查不到这个名字了，用户在页面上
 * 既更新不了也卸载不了，面板外的 Agent 会一直读那份旧的。所以只对账上记着、名字已经下线的这几条动一次手：
 * - 和装进去时一模一样（没人改过）：接替的装到同一个 Agent，旧的挪进回收站；没有接替者的只挪走；
 * - 用户改过的：那是用户的内容，原样留着，账上去掉（以后面板不再管它），提示里写明内容并进了哪个技能；
 * - 接替的已经在那里了（账上有，或者用户自己放了同名的）：不碰那一份，只把旧的挪走；那份不是现在这一版的，提示里写明要自己更新。
 *
 * 不用记「做没做过」：处理完账上就没有下线的名字了，再跑什么都不会动。导入旧备份把旧账带回来时也照样能处理
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import { getCli } from '../../shared/clis.ts'
import type { CleanupItem } from '../../shared/cli/outside-cleanup.ts'
import { RETIRED_SKILL_MAP } from '../../shared/skill-guide.ts'
import { entries } from '../bundled-skills.ts'
import { noteCleanup } from '../cli/outside-cleanup.ts'
import { log } from '../log.ts'
import { mountedSkillDir } from '../mounts/mounted.ts'
import {
  agentCopy,
  agentSkillRoot,
  dirHash,
  forgetInstall,
  installToAgent,
  recordedInstalls,
  uninstallFromAgent,
} from './agent-install.ts'
import { treeHash } from './installed-record.ts'

/** 接替的那个要不要装：这个 Agent 还在、那里还没有同名的，挂载也没带过去 */
async function wantsHeir(heir: string, agent: string) {
  if (!heir || !getCli(agent)) return false
  if ((await recordedInstalls()).some((r) => r.skill === heir && r.agent === agent)) return false
  if (await mountedSkillDir(agent, heir)) return false
  return !existsSync(path.join(agentSkillRoot(agent), heir))
}

/** 旧的挪走以后，那个 Agent 读到的接替者是什么样：没有（Agent 已经删掉）、现在这一版、还是别的（以前装的旧版、用户自己的） */
async function heirThere(heir: string, agent: string): Promise<Pick<CleanupItem, 'into' | 'stale'>> {
  const e = (await entries()).find((x) => x.name === heir)
  if (!e || !getCli(agent)) return {}
  // 挂载带过去的总是现在这一版
  if (await mountedSkillDir(agent, heir)) return { into: heir }
  const now = await dirHash(path.join(agentSkillRoot(agent), heir))
  return { into: heir, ...(now !== treeHash(agentCopy(e)) && { stale: true }) }
}

export async function replaceRetiredInstalls(): Promise<CleanupItem[]> {
  // 名字下线了、但插件又带了一个同名技能：那是有人管的，不动
  const live = new Set((await entries()).map((e) => e.name))
  const rows = (await recordedInstalls()).filter((r) => r.skill in RETIRED_SKILL_MAP && !live.has(r.skill))
  const items: CleanupItem[] = []
  for (const r of rows) {
    const heir = RETIRED_SKILL_MAP[r.skill]
    const item = { kind: 'retired-skill' as const, path: r.dir }
    try {
      const now = await dirHash(r.dir)
      if (now === r.hash) {
        // 先装接替的再挪旧的：中间断了，最多是两份都在，下次接着挪，不会两份都没有
        if (await wantsHeir(heir, r.agent)) await installToAgent({ skill: heir, agent: r.agent })
        await uninstallFromAgent(r)
        items.push({ ...item, ...(await heirThere(heir, r.agent)), result: 'trashed' })
        continue
      }
      // 目录已经不在的只去掉账，没什么可告诉用户的
      await forgetInstall(r)
      if (now) items.push({ ...item, ...(heir && { into: heir }), result: 'kept' })
    } catch (err) {
      // 目录写不了、文件被占用：账留着，下次启动再试
      log.warn('skills', `下线的技能没换成：${r.skill} ← ${r.agent}`, { error: (err as Error).message })
    }
  }
  await noteCleanup(items)
  if (items.length) log.info('skills', '装到 Agent 的技能里有下线的，换成了接替的', { items })
  return items
}
