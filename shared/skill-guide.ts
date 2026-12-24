import { pluginSkillGuide } from './plugins/index.ts'
import { skillsNamedIn } from './skills/activation.ts'
import { builtinGuide } from './skills/catalog.ts'

/**
 * 技能名的整理和角色设定里那一行：「什么时候用」写在技能目录（shared/skills/catalog.ts 的 guide），
 * 插件带的写在插件清单里（skillGuide）；用户自己装的技能没有说明时只列名字。
 * 只列名字时模型常常不知道什么时候该读；写清触发条件才会在合适的时机用上
 */

/**
 * 下线的自带技能 → 接替它的技能（没有就是空串）：本机已装的角色副本里可能还点着旧名字（用户改过的副本不会被升级），
 * 拼提示词、补装技能时换成接替的那个，免得 CLI 去找一个已经不存在的 SKILL.md
 */
export const RETIRED_SKILL_MAP: Record<string, string> = {
  // UE 编译统一由父对话申请执行，资源锁和编译排队由面板管，不再需要这份协调规则
  'ue-multi-agent-coordination': '',
  // Lua 只做语法检查（luac -p），不编译成 .luac，不再单独带一份字节码编译技能
  'lua-luac-compiler': '',
  // 测试先行并进了 project-testing
  'test-driven-development': 'project-testing',
  // 太宽泛；编码时真正用得上的扩展点、配置化规则在 coding-standards 里
  'software-architecture-design': 'coding-standards',
  // 2026-12-24 技能瘦身：内容重的并进常用的那份，用户按旧名存的设置由 server/migrations/0025-retired-skills.ts 换过来
  'verification-before-completion': 'project-testing',
  brainstorming: 'grilling',
  'task-records': 'project-documentation',
  'lua-architecture': 'lua-code-style',
  // 讲的是怎么认目录和构建命令，模型本来就会；UE 项目要守的在 ue-project-structure 里
  'project-structure': '',
}
/**
 * 插件带的技能里并掉的 → 接替它的。和自带的分开放：插件和面板各自更新，面板先更新、插件还是旧版时旧技能还在用，
 * 不能照自带的那样见名字就换。用户按旧名存的设置由 server/migrations/0027-gametest-skill.ts 换过来
 */
export const RETIRED_PLUGIN_SKILL_MAP: Record<string, string> = {
  // 2026-12-24 UE 插件：跑现成脚本和写脚本并成一份
  'ue-gametest-verify': 'ue-gametest-authoring',
}
export const RETIRED_SKILLS = new Set([...Object.keys(RETIRED_SKILL_MAP), ...Object.keys(RETIRED_PLUGIN_SKILL_MAP)]) // 模块状态：常量，加载后不改

/** 一个名字现在该用哪个技能；下线又没有接替的是空串 */
function heirOf(name: string) {
  if (name in RETIRED_SKILL_MAP) return RETIRED_SKILL_MAP[name]
  // 清单里还写着它的说明 = 装着的是旧版插件，那份技能还在
  if (name in RETIRED_PLUGIN_SKILL_MAP && !pluginSkillGuide(name)) return RETIRED_PLUGIN_SKILL_MAP[name]
  return name
}

/** 换掉下线的技能名（没有接替者的丢掉），去重后保持原顺序 */
export const resolveSkills = (names: string[]) => [...new Set(names.map(heirOf).filter(Boolean))]

/**
 * 用户话里点名的技能：known 是面板找得到的技能名，点的是下线了的就换成接替它的（用户记住的是旧名字，直接不理他会以为没生效）。
 * known 里有同名的（用户自己的技能恰好也叫这个）以那一份为准，不换
 */
export function namedSkills(text: string, known: Iterable<string>): string[] {
  const have = new Set(known)
  const said = skillsNamedIn(text, new Set([...have, ...RETIRED_SKILLS]))
  return [...new Set(said.flatMap((n) => (have.has(n) ? [n] : resolveSkills([n]))))].filter((n) => have.has(n))
}

/** 提示词里的一行：`- \`名字\`：什么时候用` */
export function skillLine(name: string) {
  const guide = builtinGuide(name) ?? pluginSkillGuide(name)
  return guide ? `- \`${name}\`：${guide}` : `- \`${name}\``
}

/**
 * 已下线、又没有接替者的技能名（去重保序）。
 * 这些技能拼提示词时要丢掉（CLI 去找一个不存在的 SKILL.md 只会报错），但报告是给人排查用的，
 * 静默丢掉会让人以为角色本来就没配这个技能，所以报告单独把它标成「已下线」。
 */
export function retiredWithoutSuccessor(names: string[]) {
  return [...new Set(names.filter((n) => n in RETIRED_SKILL_MAP && !RETIRED_SKILL_MAP[n]))]
}

/**
 * 角色设定里「要用的 Skill」那一节补上技能装在哪：角色自带的技能每轮放进这一轮的技能目录（server/skills/run-skills.ts），
 * 只写「~/.agents/skills」时模型会自己猜 ~ 是哪里——CLI 的用户目录和工作目录对不上时猜错，读到不存在的路径再弹权限卡卡住
 * （2026-11-03 真实 API 实测：「文档」子任务两次猜成 /home/user/... 和项目目录下的 .agents/skills）。没有这一节时原样返回
 */
export function withSkillDir(role: string, dir: string) {
  const head = '## 要用的 Skill\n'
  const at = role.indexOf(head)
  if (at < 0 || !dir) return role
  const end = role.indexOf('\n', at + head.length)
  const cut = end < 0 ? role.length : end
  const note = `\n这些 Skill 装在 \`${dir}\`，路径就是 \`${dir}/<名字>/SKILL.md\`：直接读这个路径，不要自己猜用户目录在哪。`
  return role.slice(0, cut) + note + role.slice(cut)
}
