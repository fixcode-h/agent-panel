/**
 * 系统提示词由哪几段拼成（ADR 0015 决策 3）。一段一个指纹：
 * - 全局说明（设置 →「部署」）、面板内说明、角色设定、称呼：随设置和角色变；
 * - 每个对话都带的技能、搜索规范、对话目录：随设置、项目变；
 * - 回复语言：由 invokeCli 统一追加在最后（prompt-lang-inject.ts），这里只记它的指纹。
 *
 * 同一个对话里用户换句话说，这几段必须逐字节一样：系统提示词变一个字，模型那边的缓存就从头重算。
 * 所以只跟这一轮有关的说明（用户点名的技能在哪、技能没准备好）不放这里，放这一轮的消息（turnSkillsNote）
 */
import type { Agent, Project, Settings, Task } from '../../shared/schema.ts'
import type { CliDefinition } from '../../shared/clis.ts'
import type { AgentCall } from '../../shared/engine/host.ts'
import { composeRole } from '../../shared/agents/role.ts'
import { IN_PANEL_NOTE } from '../../shared/mounts/block.ts'
import { promptLangRules, promptUserNameRules } from '../../shared/prompt-lang.ts'
import {
  joinSystem,
  knownSystem,
  nextSystem,
  systemHashes,
  systemPatch,
  type SystemSection,
} from '../../shared/prompt/system-sections.ts'
import { rememberSystem } from '../../shared/prompt/delta.ts'
import { searchExcludeOf } from '../../shared/search-exclude.ts'
import { searchSpecPrompt } from '../../shared/search-spec/index.ts'
import { withSkillDir } from '../../shared/skill-guide.ts'
import { namedSkillsNote, skillsNamedIn } from '../../shared/skills/activation.ts'
import { globalDocFor } from '../deploy.ts'
import { isMounted } from '../mounts/index.ts'
import type { RunSkills } from '../skills/run-skills.ts'
import type { CliEvent } from './parsers.ts'
import { forgetPromptSent } from './retry-policy.ts'

/** 段 → 补发时用的名字 */
const TITLES = {
  doc: '全局说明',
  panel: '在面板里运行',
  role: '角色设定',
  user: '怎么称呼用户',
  skills: '每个对话都带的技能',
  search: '搜索规范',
  dir: '截图和临时文件放哪',
  lang: '回复语言',
}
type Key = keyof typeof TITLES
const section = (key: Key, text: string, mark?: string): SystemSection => ({
  key,
  title: TITLES[key],
  text,
  ...(mark === undefined ? {} : { mark }),
})

export interface RuleSource {
  def: Pick<CliDefinition, 'id' | 'systemPromptFlag'>
  agent: Agent
  agents: Agent[]
  task: Pick<Task, 'params' | 'skillSlots'>
  call: Pick<AgentCall, 'params' | 'step'>
  settings: Pick<Settings, 'userName'>
  skills: Pick<RunSkills, 'dir' | 'note' | 'noteOf'>
}

/** 随设置和角色变的几段：开跑时拼一次，保活的进程等下一句前再拼一次比一比（rules-watch.ts） */
export async function ruleSections(o: RuleSource): Promise<SystemSection[]> {
  const { agent, agents, call, task, skills } = o
  const role = composeRole(agent, agents, call.params ?? (call.step ? {} : task.params), task.skillSlots).trim()
  return [
    // 设置 →「部署」的全局说明：默认不写进 CLI 的目录，每次启动随系统提示词带上（放最前，各角色共用的前缀能命中缓存）
    section('doc', await globalDocFor(o.def.id)),
    // 用户把面板挂到了这个 Agent 上（ADR 0108）：它的全局说明里有一段指到面板目录的指引，那是给面板外用的，这里叫它跳过
    section('panel', (await isMounted(o.def.id)) ? IN_PANEL_NOTE : ''),
    // 指纹按不带技能目录的角色设定算：目录名随要带的技能变，角色没变就不该整段重发
    section('role', withSkillDir(role, skills.dir), role),
    section('skills', skills.note, skills.noteOf),
    // 设置里的「称呼」也跟角色设定一起走
    section('user', promptUserNameRules(o.settings.userName)),
  ]
}

/** 这次启动交给 CLI 的系统提示词（不含语言规则：invokeCli 统一补） */
export async function systemRules(
  o: RuleSource & {
    project: Project
    git: boolean
    /** 搜索守卫这次真的会拦吗（server/hooks/enabled.ts）：没开就不写「会被退回」 */
    enforced: boolean
    dirRule: string
  },
) {
  const { def } = o
  // 搜索规范跟角色设定一起在对话开始时交给 Agent（像 AGENTS.md 一样，用户 2026-11-27）：守卫按同一份规范退回不合规范的搜索
  const searchSpec = searchSpecPrompt({ excludes: searchExcludeOf(o.project), git: o.git, enforced: o.enforced })
  const sections = await ruleSections(o)
  // 没有系统提示词参数的 CLI 不放进角色段：接在新会话任务描述的后面（compose-input.ts），角色段只放角色
  if (def.systemPromptFlag) sections.push(section('search', searchSpec), section('dir', o.dirRule))
  return { sections, searchSpec, instructions: joinSystem(sections) }
}

/**
 * 只跟这一轮有关的技能说明，拼进这一轮的消息。
 * 点名的：发完整提示时（新会话、压缩后、隔几轮的整份重发）全列；只发增量时只说这句话里新点的，之前点过的会话里已经说过
 */
export function turnSkillsNote(o: {
  skills: Pick<RunSkills, 'named'> & { failed?: string }
  call: Pick<AgentCall, 'fresh' | 'carry' | 'prompt' | 'step'>
  resume: boolean
  /** 用户这一轮的话 */
  said: string
}) {
  const { skills, call } = o
  const full = !o.resume || (!call.fresh && !call.carry)
  // 接着上一圈做的（子任务、计划的结果）：用户这一轮的话上一圈已经带过说明
  const text = call.carry ? '' : call.step ? call.prompt : o.said
  const now = new Set(
    skillsNamedIn(
      text,
      skills.named.map((s) => s.name),
    ),
  )
  return [namedSkillsNote(full ? skills.named : skills.named.filter((s) => now.has(s.name))), skills.failed]
    .filter(Boolean)
    .join('\n\n')
}

/** 这次启动之后会话里是哪一版规则：由 CLI 的事件确认，见 trackSystem */
export interface SystemTrack {
  /** 要补进这一轮消息的规则，没有就是空串；拼进去了要调 used */
  patch: string
  used: () => void
  /** 包住事件处理：CLI 收下这一轮（turn 事件）时才记账 */
  onEvent: (apply: (ev: CliEvent) => void) => (ev: CliEvent) => void
  /** 会话压缩过：作废已发规则的记录 */
  compacted: () => void
}

/**
 * 系统提示词定死在第一轮的 CLI（systemPromptPinned，Codex）：续接时补变了的段落，并记下会话里现在是哪一版。
 * 在 CLI 收下这一轮时记，不在拼输入时记：会话接不上、进程没起来时补的那段没到模型手里，记了下一轮就漏掉；
 * 也不等这次调用返回：回复完进程留着等下一句，面板这时重启就丢了记录。
 * 其他 CLI 每次启动都按新传的来，不补也不记
 */
export function trackSystem(o: {
  task: Task
  sessionKey: string
  def: Pick<CliDefinition, 'systemPromptPinned'>
  sections: SystemSection[]
  resume: string | undefined
  fork: boolean
}): SystemTrack {
  const { task, sessionKey, resume, fork } = o
  const forget = () => forgetPromptSent(task, sessionKey)
  if (!o.def.systemPromptPinned) return { patch: '', used: () => {}, onEvent: (apply) => apply, compacted: forget }
  const sections = [...o.sections, section('lang', promptLangRules())]
  const sent = systemHashes(sections)
  const rec = task.promptSent?.[sessionKey]?.system
  const prev = rec && rec.session === resume ? rec : undefined
  const save = (system: NonNullable<typeof rec>) =>
    (task.promptSent = rememberSystem(task.promptSent, sessionKey, system))
  const session = () => task.sessions[sessionKey] ?? ''
  const next = (withPatch: boolean) =>
    nextSystem({ session: session(), sent, resumed: !!resume, fork, patched: withPatch, prev })
  let patched = false
  let done = false
  return {
    patch: systemPatch(sections, knownSystem(rec, resume, fork), (k) => TITLES[k as Key] ?? k),
    used: () => (patched = true),
    onEvent: (apply) => (ev) => {
      apply(ev)
      if (ev.type !== 'turn' || done || !session()) return
      done = true
      save(next(patched))
    },
    compacted: () => {
      forget()
      // 压缩时 Codex 用这次启动传的那份重新开头，之前补发的都不需要了
      done = true
      if (session()) save({ ...next(true), now: sent })
    },
  }
}
