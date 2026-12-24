/**
 * 用户自己的全局技能（数据目录 user-skills/，ADR 0113）：一律进「我的」、默认不勾。
 * SKILL.md 头部写了 mount-category 的进那一类；和自带的同名时用他自己的这一份（面板里的对话也是这样）
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { frontField } from '../../../shared/library.ts'
import { knownCategory } from '../../../shared/mounts/categories.ts'
import { skillItemId } from '../../../shared/mounts/items.ts'
import { portabilityOf } from '../../../shared/skills/portability.ts'
import { readTree } from '../../bundled-skills.ts'
import { panelSkillStore } from '../../skills/config.ts'
import { outsideCopy } from '../../skills/outside-copy.ts'
import { panelGlobalSkills } from '../../skills/run-skills.ts'
import type { MountEntry, MountSource } from './source.ts'

const slash = (p: string) => p.replaceAll('\\', '/')

export const mySkillSource: MountSource = {
  id: 'my-skills',
  async entries() {
    const out: MountEntry[] = []
    for (const name of (await panelGlobalSkills()).sort()) {
      const dir = path.join(panelSkillStore(), name)
      const md = await readFile(path.join(dir, 'SKILL.md'), 'utf8').catch(() => '')
      if (!md) continue
      out.push({
        item: {
          id: skillItemId(name),
          kind: 'skill',
          category: knownCategory(frontField(md, 'mount-category')),
          name,
          desc: frontField(md, 'description').replace(/\s+/g, ' ').trim(),
          source: 'mine',
          recommend: false,
          requires: [],
          ...(portabilityOf(md).level === 'needs-tools' && { blocked: 'needs-tools' }),
          path: `${slash(dir)}/SKILL.md`,
        },
        files: async () => outsideCopy(new Map(await readTree(dir))),
      })
    }
    return out
  },
}
