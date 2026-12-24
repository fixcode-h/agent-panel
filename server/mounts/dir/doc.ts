/**
 * 给一个 Agent 读的约定（mount/<cli>/AGENTS.md）和写进它全局说明的那一段（ADR 0108、0113）。
 * 约定 = 说明头 + 通用约定 + 用户自己的「全局说明」；技能没挂成原生技能的（只有文字指路的）再加一份技能目录
 */
import { homedir } from 'node:os'
import type { CliDefinition } from '../../../shared/clis.ts'
import { mountBlock } from '../../../shared/mounts/block.ts'
import { skillIndexLines, type IndexedSkill } from '../../../shared/mounts/skill-index.ts'
import { composeSharedDoc, type SharedSkill } from '../../../shared/shared-doc/compose.ts'
import { globalDocFor } from '../../deploy.ts'
import { sharedRulesBody } from '../../shared-doc/index.ts'

const slash = (p: string) => p.replaceAll('\\', '/')

/** 没勾「通用约定」时只剩说明头：那时也不往全局说明里写，这份文件没有人读 */
export async function agentDoc(a: { cli: string; rules: boolean; catalog?: SharedSkill[] }): Promise<string> {
  if (!a.rules) return composeSharedDoc('', a.catalog ?? [])
  return composeSharedDoc(await sharedRulesBody(), a.catalog ?? [], await globalDocFor(a.cli))
}

/**
 * 指引里写的路径：在用户目录下面的写成 ~/…（导入语法认它，换了用户名也不用改），其余写完整路径；一律用 /
 */
function shownPath(d: CliDefinition, full: string): string {
  const home = slash(homedir())
  return d.globalDocImport && full.startsWith(`${home}/`) ? `~${full.slice(home.length)}` : full
}

/** 写进全局说明的那一段。skills 是挂成了原生技能的；没有就按「约定里有一份技能目录」写 */
export function docBlock(d: CliDefinition, docPath: string, skills?: readonly IndexedSkill[]): string {
  return mountBlock({
    docPath: shownPath(d, docPath),
    importSyntax: d.globalDocImport,
    native: !!skills,
    ...(skills?.length && d.mount?.skillIndex && { index: skillIndexLines(skills, d.mount.skillCall) }),
  })
}
