/**
 * 用户点「审查改动」、发 /review 时怎么审（报告 C9，2026-12-23）。
 * 以前除了全能对话都是当前对话自己跑一轮，意见只是一段没有编号的文字，用户没法说「第几条采纳」，自己审自己写的也容易放过。
 * 现在能派子任务的对话派一次「评审」：和收尾评审同一个角色、同一份交接单（ADR 0013）、同一个 submit_verdict 结论，
 * 意见带 R1、R2 编号，请用户逐条定采纳还是驳回；子对话里这次评审收尾门禁一样认，之后没再改就不用再评一遍。
 */
import type { Agent, Settings, Task } from '../schema.ts'
import { getCli } from '../clis.ts'
import { isChatMode, isConversation } from '../conv-mode.ts'
import { parentModeOf } from '../parent-modes/index.ts'
import { agentRun } from '../settings.ts'
import { withTaskModel } from '../tasks/run.ts'

/**
 * - child：全能对话，按用户分配开一个只读的评审子对话（shared/commands.ts 里 /review 展开的那段）
 * - subtask：派「评审」子任务（协调器、子对话、别的有角色的项目对话）
 * - cli：当前对话的 CLI 自己审一轮。没有角色的对话是直接用 CLI，Codex 走它自带的审查；
 *   Chat 页、工作流任务、接不上面板工具的 CLI 派不了子任务，也走这条
 */
export type ReviewWay = 'child' | 'subtask' | 'cli'

/** 内置「评审」：被用户停用、删掉时派不了 */
const reviewerOf = (agents: Agent[]) => agents.find((a) => a.origin === 'builtin:reviewer' && a.enabled)

export function reviewWay(task: Task, agents: Agent[], settings: Settings): ReviewWay {
  const role = task.agentId ? agents.find((a) => a.id === task.agentId) : undefined
  if (!role || !isConversation(task) || isChatMode(task)) return 'cli'
  if (!task.parentTaskId && parentModeOf(role).delegate === 'explicit') return 'child'
  const tools = !!getCli(agentRun(withTaskModel(role, task), settings).cli)?.mcp
  return tools && reviewerOf(agents) ? 'subtask' : 'cli'
}

/**
 * 审哪些改动。own：这个对话自己改过的（和「本对话改动」列的一样，收尾评审也是看这些）；
 * uncommitted：这个对话没改过文件时，看工作区里还没提交的；branch：用户写了分支名，看相对它的
 */
export type ReviewScope =
  | PlainScope
  /** 用户在 /review 后面写了一句话：范围和重点照他说的；没说范围时按 rest */
  | { kind: 'said'; text: string; rest: PlainScope }

type PlainScope =
  | { kind: 'own' }
  /** 改完已经合回去、独立分支的目录回收了：再开一轮时分支从合回去的那边重建，改动从头算，得点名从哪个提交比、比哪些文件 */
  | { kind: 'merged'; base: string; files: string[] }
  | { kind: 'uncommitted' }
  | { kind: 'branch'; branch: string }

function scopeText(s: ReviewScope): string {
  switch (s.kind) {
    case 'own':
      return '这个对话改过的文件（页面上「本对话改动」列的那些）。review 里不写 base，面板会附上全部差异。'
    case 'merged':
      return `这个对话改过、已经合回去的文件。review 里 base 写 "${s.base}"、files 写 ${JSON.stringify(s.files)}，照抄不要改，面板会附上差异（不写就取不到）。合回之后别人又改过同一个文件的也在差异里，不是这个对话改的不用提。`
    case 'uncommitted':
      return '工作区里还没提交的改动（这个对话自己没改过文件）。review 里 base 写 "HEAD"，面板会附上差异。'
    case 'branch':
      return `相对「${s.branch}」的改动（含还没提交的）。review 里 base 写 "${s.branch}"，面板会附上差异。`
    case 'said':
      return `照用户写的「${s.text}」。没说范围就是${scopeText(s.rest)}写了分支名就和它比（base 写分支名）。要重点看的写进 focus。`
  }
}

/** 用户定了以后采纳的那几条由谁改 */
const fixText = (task: Pick<Task, 'parentTaskId'>, coordinator: boolean) =>
  coordinator
    ? '采纳的交给原来改它的子对话（没有就新开一个，够得上就地微改动的可以自己改），写清编号、问题和改法；'
    : `采纳的你来改，改完用 spawn_agents 的 resume 接着这次评审只看增量；${task.parentTaskId ? '这次评审收尾时一样算数：计划里列上评审这一步（review: true），submit_merge 的 review_triage 照用户定的写；' : ''}`

/** 用户点了「审查改动」之后交给对话的要求（对话里显示的是一句短的）。发给 Agent 的，不翻译 */
export function reviewAskPrompt(
  task: Pick<Task, 'parentTaskId' | 'askUser'>,
  agents: Agent[],
  scope: ReviewScope,
  coordinator: boolean,
): string {
  const name = reviewerOf(agents)?.name ?? '评审'
  return `## 用户要审查改动
用户点了「审查改动」：派一次独立评审，把意见核实过再交给用户逐条定。用户定之前只看不改。
评审范围：${scopeText(scope)}
1. 现在就派：spawn_agents 的 agent 写「${name}」、title 写「评审改动」，带上交接单 review——goal 写这些改动要达到什么（照用户说过的话写，附验收标准），changes 按文件写改了什么、为什么，checks 写已经跑过的检查和结果（没跑过就写「没跑」）。不要自己审，也不要开子对话代替。${scope.kind === 'own' ? '这个对话里已经评过、之后又改了的，用 resume 接着那次评审只看增量。' : ''}
2. 结论推回来后，把编了号的意见（R1、R2…）逐条自己核实：读它指的代码，按它说的情况推一遍。再按原来的编号列给用户，每条写级别、问题在哪、会造成什么、你核实的结果、建议采纳还是驳回；低级和建议放在后面。用户要按编号定，这次一条都不省。没有编号的意见就说通过了。
3. ${
    task.askUser
      ? '请用户逐条定（用提问工具）：一条意见一个问题，短标题写编号，选项是「采纳」「驳回」「先记下，这次不改」，你建议的那个标成推荐；一次问不下就分几次问。'
      : '「提问」关着，不要提问：列完就结束这一轮，写明用户可以直接回「R1、R3 采纳，R2 驳回」。'
  }
4. 用户定了之后：${fixText(task, coordinator)}驳回的不改，也不再提。
名下还有子对话或工作流在跑时提醒用户：这次只看到现在为止的改动。`
}
