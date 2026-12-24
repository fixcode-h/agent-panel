/**
 * 认出跟着挂载带给 Agent 的技能（ADR 0113）：
 * - 带了的不再给「安装到 Agent」，两份一样的会在它的技能列表里出现两条；
 * - 列 Agent 自己的技能时不算它们：那是面板的，面板启动的 Agent 也不从那里读，列出来像是用户自己装的、还和面板那份重一遍。
 * 只看账本和挂载目录里现在有什么，不引挂载的其他部分：安装那边（server/skills/agent-install.ts）用它，反过来挂载又要用安装的账
 */
import { existsSync, realpathSync } from 'node:fs'
import { getCli } from '../../shared/clis.ts'
import { MOUNT_NAME } from '../../shared/mounts/pointer-schema.ts'
import { mountedSkillsDir } from './dir/layouts.ts'
import { agentMountDir, mountRoot } from './dir/paths.ts'
import { mountOf } from './ledger.ts'

/** 挂着的话是挂载目录里的那一份（/ 分隔），没挂为空 */
export async function mountedSkillDir(cli: string, skill: string): Promise<string | undefined> {
  const def = getCli(cli)
  const under = def && mountedSkillsDir(def)
  if (!under) return undefined
  const m = await mountOf(cli)
  // 卸过、只剩用户改过的几处没撤的不算挂着
  if (m?.via !== 'native' || m.leaving) return undefined
  const dir = `${agentMountDir(cli)}/${under}/${skill}`
  return existsSync(`${dir}/SKILL.md`) ? dir : undefined
}

/** 技能目录里那个链接（建不了链接时是复制的一份）下面的：<技能目录>/agent-panel/<名字>/SKILL.md。用户自己叫 agent-panel 的技能不在此列 */
const UNDER_LINK = new RegExp(`/skills/${MOUNT_NAME}/[^/]+/SKILL\\.md$`, 'i')

/** 挂载目录的两种写法：数据目录本身在链接下面时（macOS 的 /tmp），CLI 报的是换过的真实位置 */
function mountRoots(): string[] {
  const root = mountRoot()
  if (!existsSync(root)) return []
  return [root, realpathSync.native(root).replaceAll('\\', '/')]
}

/** 这个 SKILL.md 是面板挂上去的那份：CLI 报的可能是链接下面的路径，也可能已经换成真实位置 */
export function fromMount(file: string): boolean {
  const p = file.replaceAll('\\', '/')
  return UNDER_LINK.test(p) || mountRoots().some((r) => p.toLowerCase().startsWith(`${r.toLowerCase()}/`))
}
