/** 技能索引里的一行怎么算（正式后端同一份，ADR 0108） */
import { frontField } from '../library.ts'
import { builtinGuide } from '../skills/catalog.ts'
import { portabilityOf } from '../skills/portability.ts'
import type { SharedDocSkill } from './schema.ts'

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()
const slash = (p: string) => p.replaceAll('\\', '/')

/** 能不能列进索引只看关联度：通用正文的才列；依赖插件工具的、正文里直接写了面板工具的列不了 */
export function sharedSkillRow(
  a: { name: string; source: SharedDocSkill['source']; dir: string; md: string },
  off: ReadonlySet<string>,
): SharedDocSkill {
  const level = portabilityOf(a.md).level
  const blocked = level === 'standalone' ? undefined : level
  return {
    name: a.name,
    source: a.source,
    when: oneLine(builtinGuide(a.name) ?? frontField(a.md, 'description')),
    path: `${slash(a.dir)}/SKILL.md`,
    listed: !blocked && !off.has(a.name),
    ...(blocked && { blocked }),
  }
}
