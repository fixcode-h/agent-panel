/**
 * 旧接口（插件接口里开放过，gpt-image 1.x 在用）：把一份技能目录装进某个 CLI 的技能目录。
 * 新代码用 server/skills/agent-install.ts（按面板的技能装、带关联度提示、记账、能卸载，ADR 0100）；
 * 这里保留同样的签名，目录改按注册表的安装目录（shared/skills/agent-dirs.ts），装完照样记账。
 * 原说明：把一份技能（一个带 SKILL.md 的目录）装进某个 CLI 的用户级技能目录（例如 Claude Code 的 ~/.claude/skills）。
 * 面板自己对话里的插件技能按需推送，不用装（ADR 0083）；这里是给用户在面板外直接用 CLI 时也能用（用户 2026-12-02
 * 「插件设置里增加一个按钮将技能安装到 Claude 中」）。做成共用的：任何插件都按「CLI id + 技能目录」调，不各自去猜目录。
 */
import { existsSync } from 'node:fs'
import { cp, mkdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { getCli } from '../../shared/clis.ts'
import { t } from '../../shared/i18n.ts'
import { readTree } from '../bundled-skills.ts'
import { agentSkillRoot, recordManualInstall } from './agent-install.ts'

export type CliSkillState = 'missing' | 'same' | 'changed'

/** 这个 CLI 的用户级技能目录；CLI 不认识或没有用户级技能目录时抛错 */
export function cliSkillRoot(cli: string) {
  if (!getCli(cli)) throw new Error(t('不认识的 CLI：{cli}', { cli }))
  return agentSkillRoot(cli)
}

const checkName = (name: string) => {
  if (!/^[A-Za-z0-9][\w.-]*$/.test(name)) throw new Error(t('技能名不对：{name}', { name }))
}

/** 装了没有、和这一份一样不一样（目标里多出来的文件不算不一样：用户可能自己加了笔记） */
export async function cliSkillState(cli: string, name: string, srcDir: string): Promise<CliSkillState> {
  checkName(name)
  const dir = path.join(cliSkillRoot(cli), name)
  if (!existsSync(path.join(dir, 'SKILL.md'))) return 'missing'
  for (const [rel, buf] of await readTree(srcDir)) {
    const cur = await readFile(path.join(dir, rel)).catch(() => null)
    if (!cur || !cur.equals(buf)) return 'changed'
  }
  return 'same'
}

/** 装进去（已有的整个换掉）；返回装到的目录 */
export async function installSkillToCli(cli: string, name: string, srcDir: string) {
  checkName(name)
  if (!existsSync(path.join(srcDir, 'SKILL.md'))) throw new Error(t('技能目录里没有 SKILL.md：{dir}', { dir: srcDir }))
  const dir = path.join(cliSkillRoot(cli), name)
  await rm(dir, { recursive: true, force: true })
  await mkdir(path.dirname(dir), { recursive: true })
  await cp(srcDir, dir, { recursive: true })
  await recordManualInstall(name, cli, dir)
  return dir
}
