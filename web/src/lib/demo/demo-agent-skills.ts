/**
 * 演示版的「安装到 Agent」「整理 Agent 目录」（契约 shared/api-contract/agent-skills.ts，ADR 0100）。
 * 装没装记在内存里；目录、共读关系和关联度用 shared 里和正式后端同一份逻辑算，界面不用为演示版分叉
 */
import { CLIS, getCli } from '@shared/clis'
import { installDirOf, skillDirReaders } from '@shared/skills/agent-dirs'
import type { AgentDirFinding, AgentInstallState, AgentTarget } from '@shared/skills/agent-install'
import type { PortabilityInfo } from '@shared/skills/portability'

const HOME = '/home/demo'
/** 和正式后端 expandHome 一样认 ${变量:-默认}（Pi 的目录这么写）；演示里没有环境变量，取默认 */
const expand = (dir: string) => dir.replace(/\$\{\w+:-([^}]*)\}/g, '$1').replace(/^~/, HOME)

/** 技能 → Agent → 状态；预置一条「你改过」和一条「旧版」，演示版里能看到更新、改过的标记 */
const installs = new Map<string, Map<string, AgentInstallState>>([
  ['coding-standards', new Map([['claude', 'same' as const]])],
  ['verification-before-completion', new Map([['claude', 'changed' as const]])],
  ['brainstorming', new Map([['codex', 'old' as const]])],
])

/** 扫 Agent 目录的预置结果：整理完就清空，和正式版一样第二次打开横幅不再出现 */
let findings: AgentDirFinding[] = [
  {
    skill: 'systematic-debugging',
    path: `${HOME}/.agents/skills/systematic-debugging`,
    group: 'clean',
    readers: ['codex', 'pi', 'commandcode'],
    level: 'enhanced',
  },
  {
    skill: 'brainstorming',
    path: `${HOME}/.agents/skills/workflow/brainstorming`,
    group: 'clean',
    readers: ['codex', 'pi', 'commandcode'],
    level: 'enhanced',
  },
  {
    skill: 'project-testing',
    path: `${HOME}/.agents/skills/project/project-testing`,
    group: 'changed',
    readers: ['codex', 'pi', 'commandcode'],
    level: 'enhanced',
  },
  {
    skill: 'gpt-image',
    path: `${HOME}/.claude/skills/gpt-image`,
    group: 'mine',
    readers: ['claude'],
    agent: 'claude',
    level: 'panel-only',
  },
]
/** 升级时被换掉的、用户改过的自带技能（只给一次，和正式版 takeEditedNotice 一样） */
let edited = ['grilling']

function targets(active: string[]): AgentTarget[] {
  return CLIS.filter((d) => active.includes(d.id) && installDirOf(d)).map((d) => ({
    id: d.id,
    name: d.name,
    color: d.color,
    dir: installDirOf(d),
    path: expand(installDirOf(d)),
    readers: skillDirReaders(CLIS, installDirOf(d)).filter((x) => x !== d.id),
  }))
}

/** 每个技能装到了哪些 Agent（列表行尾的颜色点） */
export function demoInstalledAgents(name: string) {
  return [...(installs.get(name)?.keys() ?? [])]
}

export function demoAgentSkills(
  method: string,
  seg: string[],
  body: Record<string, unknown>,
  active: string[],
  portability: (name: string) => PortabilityInfo | null,
): unknown {
  const [, what, name] = seg
  if (what === 'agent-dirs') {
    if (seg[2] === 'cleanup') {
      const remove = (body.remove as string[] | undefined) ?? []
      const adopted = findings.filter((f) => f.group === 'mine')
      for (const f of adopted) {
        if (!f.agent) continue
        const m = installs.get(f.skill) ?? new Map<string, AgentInstallState>()
        m.set(f.agent, 'same')
        installs.set(f.skill, m)
      }
      findings = findings.filter((f) => f.group !== 'mine' && !remove.includes(f.path))
      // 没勾的「改过的」留在原处，下次扫照样能扫出来；正式版也一样
      return { removed: remove, adopted: adopted.length }
    }
    const out = { findings, edited }
    edited = []
    return out
  }
  if (name === 'install' || name === 'uninstall') {
    const skill = String(body.skill ?? '')
    const agent = String(body.agent ?? '')
    const p = portability(skill)
    if (!p) throw new Error(`没有自带的 Skill「${skill}」`)
    const def = getCli(agent)
    if (!def || !installDirOf(def)) throw new Error(`不认识的 CLI：${agent}`)
    const m = installs.get(skill) ?? new Map<string, AgentInstallState>()
    if (name === 'uninstall') {
      if (!m.has(agent)) throw new Error(`「${skill}」不是面板装到这个 Agent 的，面板不动它`)
      m.delete(agent)
      return { ok: true }
    }
    if (p.level === 'panel-only' && !body.force) throw new Error(`「${skill}」只能在面板里用，确认仍要安装再装`)
    m.set(agent, 'same')
    installs.set(skill, m)
    return { dir: `${expand(installDirOf(def))}/${skill}` }
  }
  const p = portability(decodeURIComponent(name ?? ''))
  if (!p || method !== 'GET') throw new Error(`没有自带的 Skill「${name}」`)
  const skill = decodeURIComponent(name ?? '')
  const ts = targets(active)
  return {
    targets: ts,
    rows: ts.map((a) => ({
      agent: a.id,
      path: `${a.path}/${skill}`,
      // 演示：Pi 目录里放一份同名的、不是面板装的，弹窗里能看到「会先挪进回收站」
      state: installs.get(skill)?.get(a.id) ?? (a.id === 'pi' && skill === 'coding-standards' ? 'foreign' : 'missing'),
    })),
    portability: p,
  }
}
