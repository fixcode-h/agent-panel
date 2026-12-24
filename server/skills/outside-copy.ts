/**
 * 技能给面板外用的那一份：「安装到 Agent」的副本和挂载目录里的技能都是它，只有这一处。
 * 不带面板补充（panel.md、panel/，ADR 0107）；还没拆分的（用户自己的、旧版插件带的）正文里直接写了面板工具，
 * 在 SKILL.md 开头加「不在面板里时」的说明
 */
import { withoutPanelPart } from '../../shared/skills/panel-part.ts'
import { portabilityOf, withOutsideNote, type PortabilityInfo } from '../../shared/skills/portability.ts'

const skillText = (files: Map<string, Buffer>) => files.get('SKILL.md')?.toString('utf8') ?? ''

export const portabilityOfFiles = (files: Map<string, Buffer>): PortabilityInfo => portabilityOf(skillText(files))

export function outsideCopy(files: Map<string, Buffer>): Map<string, Buffer> {
  const p = portabilityOfFiles(files)
  const out = withoutPanelPart(files)
  if (p.level !== 'enhanced') return out
  out.set('SKILL.md', Buffer.from(withOutsideNote(skillText(files), p.tools), 'utf8'))
  return out
}
