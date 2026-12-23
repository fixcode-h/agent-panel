/**
 * 停在等下一句的 CLI 进程（保活）系统提示词是启动时那份，改不了。用户在它等着的时候改了角色、全局说明、称呼，
 * 或者下一句点名了一个它没带的技能：把消息交给它，它仍按旧规则做、也找不到那个技能。
 * 所以交消息之前按现在的内容再拼一遍规则比一比，对不上就让这个进程退出，按正常的续接重开
 * （Claude Code 重开时带新的系统提示词，Codex 把变了的段落补进消息）。
 * 不在旧进程的消息里补一份：那份会永久留在历史里，下次再改时和系统提示词里的新版打架
 */
import type { Agent, Settings, Task } from '../../shared/schema.ts'
import { turnRole } from '../../shared/conv-mode.ts'
import { systemHashes } from '../../shared/prompt/system-sections.ts'
import { RETIRED_SKILLS } from '../../shared/skill-guide.ts'
import { skillsNamedIn } from '../../shared/skills/activation.ts'
import { log } from '../log.ts'
import { loadedSettings } from '../settings.ts'
import { placeableSkillNames, type RunSkills } from '../skills/run-skills.ts'
import { taskLog } from '../tasks/log.ts'
import { ruleSections, type RuleSource } from './system-rules.ts'

export interface RulesWatch {
  /** 按现在的角色、设置再拼一遍规则；text 是准备交给它的那句话 */
  recheck: (text: string) => Promise<void>
  /** 上一次核对发现对不上了：这个进程不能再接消息 */
  stale: () => boolean
}

/** 进程还配不配得上现在的选择和规则（still-current.ts + 这里） */
export interface StillCurrent {
  (): boolean
  recheck: RulesWatch['recheck']
}

export const withRules = (still: () => boolean, rules: RulesWatch): StillCurrent =>
  Object.assign(() => still() && !rules.stale(), { recheck: rules.recheck })

export function watchRules(o: {
  /** 只有对话的普通一轮会留着进程等下一句，别的不用比 */
  active: boolean
  task: Task
  /** 这次启动用的角色（认是哪一个，内容每次重新取） */
  roleId: string
  source: Omit<RuleSource, 'agent' | 'agents' | 'settings' | 'skills'>
  settings: Settings
  skills: RunSkills
  /** 现在存着的角色（含项目里填的参数）；没给时按启动时的比 */
  agents: () => Promise<Agent[]>
}): RulesWatch {
  const { task, skills } = o
  const read = async () => {
    const agents = await o.agents()
    const agent = turnRole(task, agents, o.roleId)
    // 角色被删了：不为这个结束进程，等下次真要重开时按原来的规矩报错
    if (!agent) return ''
    const settings = loadedSettings() ?? o.settings
    return JSON.stringify(systemHashes(await ruleSections({ ...o.source, agent, agents, settings, skills })))
  }
  // 起点也用同一个函数现算，不拿启动时传下来的那份：两边口径差一点（例如父对话给子对话换了模型），每句话都会误判成变了
  const start = o.active ? read().catch(() => '') : Promise.resolve('')
  let stale = false
  const check = async (text: string) => {
    if (stale || !o.active) return
    // 一起读：每条消息交出去之前都要过这里，别让用户的话多等
    const [was, now, known] = await Promise.all([start, read(), text ? placeableSkillNames() : []])
    const missing = skillsNamedIn(text, known).filter((n) => !RETIRED_SKILLS.has(n) && !skills.names.includes(n))
    stale = (!!was && !!now && was !== now) || missing.length > 0
    if (stale)
      taskLog(task.id, '等下一句的 CLI 带的规则或技能不是现在的，重开', {
        rules: was !== now || undefined,
        skills: missing.length ? missing.join('、') : undefined,
      })
  }
  let queue: Promise<void> = Promise.resolve()
  return {
    // 排队核对：几条消息同时到时按先来后到交，不会因为后一条核对得快就插到前面
    recheck: (text) =>
      (queue = queue
        .then(() => check(text))
        // 核对不了就照常交给它，不能因为读不出设置就把用户的话扣下
        .catch((e) => log.warn('task', '核对等下一句的规则失败', { task: task.id, error: (e as Error).message }))),
    stale: () => stale,
  }
}
