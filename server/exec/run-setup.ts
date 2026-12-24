// runAgent 开跑前的准备（重构文档第 3 条：按阶段拆 runAgent）：
// resolveTarget 定下这次用哪个角色、哪个 CLI、哪个模型和目录（不能跑就给出原因），
// prepareLaunch 拼角色设定、这一轮的输入和启动参数，并把启动命令记到任务 / 节点上。
// 这两步只读任务和设置、不碰 RunState，失败也不会留下半截状态。
import { stat } from 'node:fs/promises'
import { getCli } from '../../shared/clis.ts'
import { knownVersion } from '../detect.ts'
import { cliSettings, runKeyOf, runSettings, type AgentRun } from '../../shared/settings.ts'
import { cliMissingText, problemText } from '../../shared/providers/problem.ts'
import { roleSkillNames } from '../../shared/agents/role.ts'
import { fillSkills } from '../../shared/expose.ts'
import { namedSkills } from '../../shared/skill-guide.ts'
import { parentModeOf } from '../../shared/parent-modes/index.ts'
import type { AgentCall } from '../../shared/engine/host.ts'
import { t } from '../../shared/i18n.ts'
import { readHooks } from '../hooks/store.ts'
import { searchGuardOn } from '../hooks/enabled.ts'
import { alwaysSkills } from '../../shared/skills/catalog.ts'
import { noteSkillUsage } from '../../shared/skills/usage.ts'
import { agentUsage } from './usage-record.ts'
import { taskFiles } from '../task-files.ts'
import { log } from '../log.ts'
import type { RealContext } from './real-context.ts'
import type { RunState } from './run-state.ts'
import { hookMarker } from '../../shared/hooks/index.ts'
import type { Settings, Task } from '../../shared/schema.ts'
import { noteTurnCli } from '../../shared/task.ts'
import { resolveModelRun } from './model-run.ts'
import { composeInput } from './compose-input.ts'
import { launchOptions } from './launch-options.ts'
import { callRun, cliState } from './call-run.ts'
import type { RunSeat } from './run-key.ts'
import { apiNotReady } from './api-ready.ts'
import { spendBlocked } from '../usage/cap.ts'
import { pluginRunTools } from './plugin-run.ts'
import { systemNote } from './recovery.ts'
import { anySignal, yieldApiSlot } from './api-gate.ts'
import { backgroundGrant } from '../grants/background.ts'
import { dispatchedReview, grantMode } from '../grants/mode.ts'
import { makeAlert } from '../../shared/alerts.ts'
import { NO_SKILLS, placeableSkillNames, prepareRunSkills, type RunSkills } from '../skills/run-skills.ts'
import { projectMcpForRun } from '../mcp-library/run.ts'
import { pluginMcpForRun } from '../plugins/declared-mcp.ts'
import type { createFileEvents } from './file-events.ts'
import { systemRules, trackSystem, turnSkillsNote } from './system-rules.ts'
import { watchRules } from './rules-watch.ts'

/**
 * 定下这次调用的角色、走谁家的哪个模型、用哪个 CLI 和目录；不能跑时给出写给用户的原因。
 * seat 给了就登记「这一次在用谁」（run-key.ts），调用收完由给的人注销。
 * kind 是对话里那一行按哪类说明：还没启动 CLI 就拦下的，不写的话会归成「Agent 执行失败」、教人去看 stderr
 */
export async function resolveTarget(ctx: RealContext, call: AgentCall, seat?: RunSeat) {
  const { task, settings, project } = ctx
  const picked = callRun(ctx, call)
  if (!picked) return { error: t('找不到执行这一步的角色，可能已被删除') }
  const { id, found, agent, run } = picked
  if (id && found.id !== id)
    log.info('agent', 'Chat 对话的角色已被删除，按内置助手跑', { task: task.id, agentId: call.agentId })
  const cliId = run.cli
  const def = getCli(cliId)
  if (!def) return { error: t('未知的 Agent：{cli}', { cli: cliId }) }
  // 供应商删了、没有共同的协议、没有能跑它的 CLI：说清楚，不悄悄换一家
  if (run.problem) return { error: runProblem(run, settings), kind: 'model' as const }
  // 密钥解不开、没填的也在这里拦下
  const keyless = apiNotReady(run, settings)
  if (keyless) return { error: keyless, kind: 'auth' as const }
  // 同一个 CLI 这一轮走哪家：接口、密钥、环境变量、模型映射都从这一轮的设置里取，不能再用 settings 里它自己绑的那家
  const turn = runSettings(settings, run)
  const cs = cliSettings(turn, cliId)
  const missing = cliState(run, cs, ctx.clis)
  if (missing)
    return { error: cliMissingText(run.route, settings, missing, readyClis(ctx)), kind: 'cli_missing' as const }
  if (!agent.enabled) return { error: t('角色「{name}」已停用', { name: agent.name }) }
  const cwd = project.path
  const dir = await stat(cwd).catch(() => null)
  if (!dir?.isDirectory()) return { error: t('项目目录不存在：{dir}', { dir: cwd || t('（未设置）') }) }
  const over = await spendBlocked(run.api)
  if (over) return { error: over, kind: 'budget' as const }

  const model = run.model
  // 思考强度（模型不认的换掉或去掉）和上下文上限在 model-run.ts 算
  const { entries, requested, effort, manual, limits } = await resolveModelRun(cliId, run, cs, turn)
  seat?.take({
    taskId: task.id,
    step: call.step?.id ?? '',
    key: runKeyOf(run, settings),
    cli: cliId,
    model,
    api: run.api,
  })
  return { found, agent, run, turn, cliId, def, cs, cwd, model, entries, requested, effort, manual, limits }
}

/** 选不了的原因；是临时换过去的那家出的问题时，说清还能换回去（不悄悄退回原来那家：它就是断了才换的） */
function runProblem(run: AgentRun & { swapped?: string }, settings: Settings) {
  const why = problemText(run.problem!, settings)
  return run.swapped ? t('{why}。这是临时换过去的备用，点「换回去」用回原来的模型', { why }) : why
}

/** 装了而且启用的 CLI：没装时告诉用户还能改用哪几个 */
const readyClis = (ctx: RealContext) => (ctx.clis ?? []).filter((c) => c.installed && c.enabled).map((c) => c.id)

export type RunTarget = Exclude<Awaited<ReturnType<typeof resolveTarget>>, { error: string }>

/** 拼启动要用的角色设定、这一轮的输入和启动参数 */
export async function prepareLaunch(
  ctx: RealContext,
  call: AgentCall,
  target: RunTarget,
  o: {
    step: string
    chat: boolean
    op: AgentCall['op']
    resume: string | undefined
    fork: Parameters<typeof launchOptions>[0]['fork']
    carry: string
    windowFor: (model: string) => number
  },
) {
  const { task, settings } = ctx
  const { found, agent, cliId, def, cs, cwd, model, effort, limits } = target
  const { step, chat, op, resume, fork, carry, windowFor } = o
  // 这一轮只带角色自带的技能（ADR 0083）：角色点名的、用户设成每个对话都带的，放进这一轮的技能目录（server/skills/run-skills.ts）；
  // 其余的由面板按情境推正文
  const roleSkills = fillSkills(roleSkillNames(agent, ctx.agents), task.skillSlots)
  const always = alwaysSkills(await readHooks())
  // 用户点名的技能也带上（对话目标、第一句要求、这一轮的话）：不然 Agent 照技能目录猜路径读不到，就去磁盘上翻（2026-12-01 实跑）。
  // 第一句要求也算，后面几轮接着做时技能还在。点的是下线了的旧名字，带接替它的那个
  const asked = [task.goal, task.messages.find((m) => m.role === 'user')?.text, call.prompt].join('\n')
  const named = namedSkills(asked, await placeableSkillNames())
  const skills = await launchSkills(ctx, def, { roleSkills, always, named }, step, call.agentId)
  // 会话栏「环境 → 技能」：这一轮带的（对话自己的会话；子任务的不记在角色那一条上）
  const skillUse = step ? undefined : agentUsage(task, call.agentId, model, windowFor(model))
  noteSkillUsage(skillUse, { carried: skills.names })
  const taskDir = await taskFiles(task.id) // 对话目录：截图和临时文件放这里，规则进系统提示词（见 task-files.ts）
  // 搜索守卫没开的对话（全能、设置里关掉）只说规范，不说会被退回
  const enforced = await searchGuardOn({ task, agent, project: ctx.project, call, def })
  // 系统提示词由哪几段拼成见 system-rules.ts；回复语言规则由 invokeCli 统一补（prompt-lang-inject.ts）
  const source = { def, task, call }
  const { sections, searchSpec, instructions } = await systemRules({
    ...source,
    agent,
    agents: ctx.agents,
    settings,
    skills,
    project: ctx.project,
    git: ctx.isGit,
    enforced,
    dirRule: taskDir.rule,
  })
  // 系统提示词定死在第一轮的 CLI（Codex）：续接时补变了的段落，记下会话里现在是哪一版
  const system = trackSystem({ task, sessionKey: call.sessionKey, def, sections, resume, fork: !!fork })
  // 保活的进程等下一句时，看这些规则还是不是现在的
  const rules = watchRules({
    active: chat && !op,
    task,
    roleId: found.id,
    source,
    settings,
    skills,
    agents: ctx.latestAgents ?? (async () => ctx.agents),
  })
  // 这一轮交给 CLI 的输入（补充、/命令、带过去的对话、编排说明、教训、角色设定）在 compose-input.ts 里拼
  const composed = await composeInput({
    ctx,
    call,
    def,
    cliId,
    cwd,
    chat,
    step,
    resume,
    carry,
    instructions,
    searchSpec,
    taskDir,
    found,
    system,
    skillsNote: turnSkillsNote({ skills, call, resume: !!resume, said: ctx.prompt }),
    onSkillPushed: (name) => noteSkillUsage(skillUse, { pushed: [name] }),
  })
  // 启动参数和环境变量（自动压缩、上下文上限、放行的目录这些）在 launch-options.ts
  const { pct, build, env } = await launchOptions({
    ctx,
    def,
    cs,
    turn: target.turn,
    agent,
    model,
    effort,
    limits,
    resume,
    fork,
    op,
    chat,
    instructions,
    taskDir,
    cwd,
    windowFor,
    skills,
  })

  // 记下这次启动的命令，任务页里可以复制出来自己跑一遍排查问题；角色设定很长，用占位代替
  const argv = [
    cs.command,
    ...def
      .buildArgs({ ...build, options: build.options ?? cs.options, cliVersion: knownVersion(def.id) })
      .map((a) => (build.systemPrompt && a === build.systemPrompt ? t('<角色设定>') : a)),
  ]
  const owner = step ? task.steps.find((s) => s.id === step) : undefined
  if (owner) owner.command = argv
  else {
    task.command = argv
    if (chat) noteTurnCli(task, cliId)
  }
  log.info('agent', `启动 ${def.name}`, { task: task.id, step, agent: agent.name, cwd, command: argv.join(' ') })

  // run_background 的命令和 CLI 自己跑的过同一道授权；弹了卡等用户点的时候才让出 API 名额（也不算空闲卡住），
  // 不用问的命令不让：让出再拿回要排在别人后面，编译、测试会晚开始
  const review = dispatchedReview(agent.origin, { step, parentTaskId: task.parentTaskId })
  const mode = grantMode(def, build.permission, review)
  if (composed.orch)
    composed.orch.grantCommand = (command, signal) => {
      const ask = {
        task,
        newId: ctx.newId,
        changed: ctx.changed,
        signal: signal ? anySignal(ctx.signal, signal) : ctx.signal,
      }
      const wait = <T>(go: () => Promise<T>) => yieldApiSlot(ctx, step, go)
      return backgroundGrant(ask, { command, step, agentId: call.agentId, mode, wait })
    }

  return { instructions, input: composed.input, orch: composed.orch, pct, build, env, owner, mode, system, rules }
}

/**
 * 这一轮带上的技能（角色自带的、每个对话都带的、项目打开的按项目技能）：准备失败时在对话里写一行警告，这一轮不带它们照常跑
 * （不悄悄吞掉：Agent 说找不到技能时用户要知道为什么）
 */
async function launchSkills(
  ctx: RealContext,
  def: RunTarget['def'],
  want: { roleSkills: string[]; always: string[]; named: string[] },
  step: string,
  agentId: string,
): Promise<RunSkills & { failed?: string }> {
  try {
    return await prepareRunSkills({
      def,
      projectId: ctx.project.id,
      opened: ctx.project.capabilities?.skills,
      ...want,
    })
  } catch (err) {
    ctx.task.messages.push({
      ...systemNote(ctx.newId(), agentId, step, t('这一轮要带的技能没能带上，Agent 暂时用不了它们。')),
      alert: makeAlert('warn', (err as Error).message, 'panel'),
    })
    ctx.changed(true)
    // 也告诉 Agent：不然它以为技能都在，照着技能目录去找、找不到才发现（复盘 P1-5 子任务 h2）
    const note = `【面板】这一轮要带的技能没能准备好（${(err as Error).message}），技能目录里可能没有它们；要用到技能里的做法时先告诉用户，不要自己猜。`
    return { ...NO_SKILLS, failed: note }
  }
}

/**
 * 插件给 Agent 的工具（ADR 0059）：开着的插件按这轮对话决定挂不挂，新会话的提示词里说明怎么用；令牌只在这一轮有效。
 * 插件改了的文件经 fileEvents 记成这一轮的改动
 */
export async function attachPlugins(
  ctx: RealContext,
  call: AgentCall,
  who: {
    agent: RunTarget['agent']
    resume: string | undefined
    fork: unknown
    cwd: string
    step: string
    agentId: string
    conversation: boolean
  },
  fileEvents: ReturnType<typeof createFileEvents>,
) {
  const { agent, resume, fork, cwd, step, agentId, conversation } = who
  const tools = await pluginRunTools(
    ctx,
    // 角色参数和角色设定用的同一份：节点上填的，对话里选的
    {
      agent,
      resume: !!resume,
      fork: !!fork,
      cwd,
      step,
      agentId,
      conversation,
      sessionKey: call.sessionKey,
      // 协调器 / 全能对话本身才有模式：子对话、它派的子任务、工作流节点拿到的插件工具照旧一个不少
      ...(call.orch?.coordinator && { parentMode: parentModeOf(agent).key }),
      params: call.params ?? (step ? {} : ctx.task.params),
    },
    {
      // 插件的改文件类工具：执行前过工具前守卫（守卫在下面 hookOptions 里装到 call.orch 上，调用时才取），
      // 改了的文件和 CLI 自己的改文件工具一样记成这一轮的改动、登记归属
      guardEdit: async (tool, paths, input) => (await call.orch?.guardEdit?.(tool, paths, input)) ?? '',
      changed: (files) => {
        for (const f of files)
          fileEvents.track({ kind: 'edit', label: f, detail: '' }, { path: f, add: 0, del: 0 }, false)
      },
      // 插件的长任务交给面板的后台命令（插件框架改进 G1）：和 run_background 同一套监管，结果推回这个对话
      background: async (job) => {
        const orch = call.orch
        if (!orch?.canBackground) return { ok: false, info: '这个对话不能用后台命令：插件自己跑' }
        return orch.runBackground({
          command: String(job.command ?? ''),
          name:
            String(job.name ?? '').trim() ||
            String(job.command ?? '')
              .split('\n')[0]
              .slice(0, 40),
          cwd: String(job.cwd ?? ''),
          exclusive: job.exclusive === true,
          ...(Number(job.timeoutMinutes) > 0 && { timeoutMinutes: Number(job.timeoutMinutes) }),
        })
      },
    },
  )
  // 全局 MCP 库里按项目生效、这个项目打开了的条目（每轮注入，见 server/mcp-library/run.ts）；
  // 和插件工具同一个时机取：都是「这个项目这一轮交给 Agent 什么」，压缩、审查这类操作都不带
  const project = ctx.task.projectId && ctx.task.projectId === ctx.project?.id ? ctx.project : undefined
  // 开着的插件声明的外部 MCP 服务（插件接口 11）同样每轮注入，用户库里同名的以用户的为准
  const lib = await projectMcpForRun(project)
  const fromPlugins = await pluginMcpForRun(
    project?.id,
    lib.map((e) => e.server.name),
  )
  return { ...tools, projectMcp: [...lib, ...fromPlugins] }
}

/** 钩子拦住、让它接着做时记一行「面板让它接着做」，之后的输出另起一条（runAgent 交给 hookOptions 的 mark） */
export function hookMark(c: { ctx: RealContext; task: Task; st: RunState; agentId: string; step: string }) {
  return (reason: string) => {
    c.st.cur = undefined
    c.task.messages.push(hookMarker(reason, c.ctx.newId(), c.agentId, c.step))
    c.ctx.changed(true)
  }
}
