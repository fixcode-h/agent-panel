/**
 * 启动 CLI 的参数和环境变量：模型、强度、权限、续接 / 分叉、系统提示词、放行的目录、自动压缩、上下文上限。
 * 从 runner.ts 拆出来（文件行数上限，见 docs/lessons/file-caps.md）；按 CLI 定义里的字段拼，不按 CLI 的名字分支
 */
import { parentModeOf } from '../../shared/parent-modes/index.ts'
import type { Agent, Settings } from '../../shared/schema.ts'
import type { BuildOptions, getCli } from '../../shared/clis.ts'
import type { AgentCall } from '../../shared/engine/host.ts'
import { agentPermission, type cliSettings } from '../../shared/settings.ts'
import { autoCompactPct } from '../../shared/models/auto-compact.ts'
import { limitEnvVars, longContextModel, type ModelLimits } from '../../shared/models/limits.ts'
import { trustFor } from '../../shared/cli/trust.ts'
import { pluginArgs } from '../../shared/role-plugins.ts'
import { attachmentAddDirs } from '../attachments.ts'
import { UPLOADS_DIR } from '../uploads.ts'
import { handoffDirOf } from '../store.ts'
import type { taskFiles } from '../task-files.ts'
import { noPushEnv } from './no-push.ts'
import { compactBySummary } from './op-prompts.ts'
import { childEnv } from './process.ts'
import { pluginEnvForRun, prependPath } from '../plugins/declared-env.ts'
import { searchExcludeEnv } from './search-exclude-env.ts'
import type { RealContext } from './real-context.ts'
import type { RunSkills } from '../skills/run-skills.ts'
import { cachedModels } from '../models.ts'
import { effectiveFast, fastAvailable } from '../../shared/tasks/fast.ts'
import { docRootOf } from '../module-map.ts'
import { existsSync } from 'node:fs'
import path from 'node:path'

export interface LaunchArgs {
  ctx: RealContext
  def: NonNullable<ReturnType<typeof getCli>>
  cs: ReturnType<typeof cliSettings>
  /** 这一轮的整份设置（run-setup.ts 的 resolveTarget）：同一个 CLI 可能走不同的供应商 */
  turn: Settings
  agent: Agent
  model: string
  effort: string | undefined
  limits: ModelLimits
  resume: string | undefined
  fork: BuildOptions['fork']
  op: AgentCall['op']
  chat: boolean
  instructions: string
  taskDir: Awaited<ReturnType<typeof taskFiles>>
  cwd: string
  windowFor: (model: string) => number
  /** 这一轮带上的按项目技能（server/skills/run-skills.ts）：参数加在后面，走协议的在开会话前发请求 */
  skills: Pick<RunSkills, 'args' | 'rpc'>
}

export async function launchOptions(a: LaunchArgs) {
  const { ctx, def, cs, turn, agent, model, effort, limits, resume, fork, op, chat, instructions } = a
  const { taskDir, cwd, windowFor, skills } = a
  const { task } = ctx
  // 自动压缩：Claude Code 用环境变量，Codex 用配置（按上下文窗口换算成 token 数）；Command Code 由面板在一轮结束后压缩。
  // 没亲手选过百分比时，CLI 自家的模型不传、由它自己决定（shared/models/auto-compact.ts）
  const pct = autoCompactPct(def, cs, model, cs.api)
  const build: BuildOptions = {
    // API 方式下上下文窗口够大时按 CLI 定义加长上下文后缀（Claude Code 的 [1m]）：它认得出的自家模型只认这个，
    // 不看环境变量里的窗口。账号方式不加：账号的模型窗口 CLI 自己知道，有的套餐也用不了 1M，加了反而报错
    model: cs.api ? longContextModel(def, model, limits.context) : model,
    effort,
    // 按这一轮实际用的 CLI 取：临时改道、换供应商都可能换掉角色原来的 CLI，权限档的名字不通用
    permission: agentPermission(agent, turn, def.id),
    // 项目设置里信任了（或明确不信任）这个 CLI 的项目配置：按定义加参数（ADR 0050）
    trust: trustFor(def, ctx.project),
    extraArgs: [...cs.extraArgs, ...agent.extraArgs, ...pluginArgs(def, agent.plugins), ...skills.args],
    skillsRpc: skills.rpc,
    maxTurns: cs.maxTurns || undefined,
    resume,
    fork,
    // 审查走 CLI 自己的审查模式，压缩走协议；其余的已经换成普通的一轮
    op:
      (op?.kind === 'compact' ? !compactBySummary(def, resume) && def.compact : def.review) === 'native'
        ? op
        : undefined,
    systemPrompt: def.systemPromptFlag && instructions ? instructions : undefined,
    // 图片附件拷在对话目录的 attachments/ 下（对话目录在下面一并放行）；其余按原来的绝对路径交给 Agent，
    // 工作目录之外的那些要放行。交接的完整结果在数据目录里，启动前就建好目录并放行（见 handoffDirOf）
    addDirs: [
      ...attachmentAddDirs(
        task.messages.flatMap((m) => m.attachments ?? []),
        { cwd, uploadsRoot: UPLOADS_DIR },
      ),
      handoffDirOf(task.id),
      // 这一轮中途开了独立分支（begin_edit）、还在原目录跑：读独立分支里的文件不再每次弹确认
      ...(task.worktree?.state === 'active' && task.worktree.path !== cwd ? [task.worktree.path] : []),
      // 对话目录在工作目录外：放行，Agent 才能读到拷进来的图片、把截图和临时文件写进去
      taskDir.dir,
      // 项目的文档根在项目外（P4 的 ProjectDoc/docs）：提示词让 Agent 先读那里的模块文档、写也写到那里，
      // 不放行时 Claude Code 每读一次都弹授权卡，子任务卡在授权上好几分钟（2026-12-19 导出）
      ...(await outsideDocRoot(ctx, cwd)),
    ],
    noEdit: chat && !!ctx.beginEdit,
    // 全能对话（shared/parent-modes）保留 CLI 自带的子代理做只读调研：原汁原味用 CLI；子对话、子任务、节点照旧关
    nativeAgents: chat && !task.parentTaskId && !!task.projectId && parentModeOf(agent).nativeAgents,
    autoCompactTokens: pct && def.autoCompact === 'config' ? Math.floor((windowFor(model) * pct) / 100) : undefined,
    contextWindow: limits.context || undefined,
    maxOutput: limits.maxOutput || undefined,
    // 对话的标题交给能给会话起名的 CLI，在它自己的会话列表里认得出是哪个对话
    title: chat && task.title ? task.title : undefined,
    // 快速模式（CLI 设置的 options.fast）：模型或登录方式开不了时不传
    options: { ...cs.options, fast: runFast(def, cs, model, turn) },
  }
  // 插件声明的环境变量（插件接口 11）放在最前：和账号设置同名时以账号设置为准，插件不覆盖用户自己的配置
  const plugin = await pluginEnvForRun(task.projectId === ctx.project.id ? task.projectId : undefined)
  const env = childEnv([
    ...plugin.vars,
    ...cs.env,
    ...(pct && def.autoCompact === 'env' && def.autoCompactEnv
      ? [{ key: def.autoCompactEnv, value: String(pct) }]
      : []),
    // 用户在环境变量里自己写了同名的，以设置里这一档的值为准（写在后面）
    ...limitEnvVars(def, limits),
    ...noPushEnv(task, ctx.project.gitPolicy),
    ...(await searchExcludeEnv(ctx)),
  ])
  // 插件包里的可执行文件目录前置到 PATH，Agent 的命令行才找得到（例如包装来的命令行工具）
  prependPath(env, plugin.pathPrepend)
  return { pct, build, env }
}

/** 文档根不在工作目录里时给出它（放行目录用）；算不出来或就在工作目录里时不给 */
async function outsideDocRoot(ctx: RealContext, cwd: string): Promise<string[]> {
  if (!ctx.project.path) return []
  const root = await docRootOf(ctx.project.path, ctx.agents).catch(() => '')
  if (!root || !existsSync(root)) return []
  const rel = path.relative(cwd, root)
  return rel && (rel.startsWith('..') || path.isAbsolute(rel)) ? [root] : []
}

/** 这一轮开不开快速模式：只用已经读过的模型列表判断支不支持（不为这个再跑一次 CLI），没读过时交给 CLI 自己判断 */
export function runFast(
  def: Pick<LaunchArgs['def'], 'id' | 'options'>,
  cs: LaunchArgs['cs'],
  model: string,
  turn?: Settings,
) {
  const list = cachedModels(def.id, turn)
  const hit = list?.models.find((m) => (model ? m.id === model : m.isDefault))
  const available = fastAvailable({
    defines: !!def.options?.some((o) => o.id === 'fast'),
    auth: cs.api ? 'api' : list?.auth,
    model: { known: !!hit, fast: hit?.fast },
  })
  return effectiveFast(cs.options.fast, available)
}
