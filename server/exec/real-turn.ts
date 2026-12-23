/** 真实执行一轮：调度交给执行引擎（shared/engine/index.ts），调用 Agent 时经 runner 启动对应 CLI。从 runner.ts 拆出 */
import { HANDOFF_DIR } from '../store.ts'
import { bugSource, workDirOf } from './bug-source.ts'
import { bugWho, collectBugEnv } from './bug-env.ts'
import { docRootOf, lookupModuleDocs, moduleIndexText } from '../module-map.ts'
import { runEngineTurn } from '../../shared/engine/index.ts'
import type { EngineHost } from '../../shared/engine/host.ts'
import type { RealContext } from './real-context.ts'
import { activePlan, inputUnhandled, planNotice } from '../../shared/plan/index.ts'
import { askPushRequest, dropOwnRequests, panelRequest } from './panel-requests.ts'
import { gateDeny, overrideRequest } from '../hooks/overrides.ts'
import { cherryPickGrant } from '../grants/cherry-pick.ts'
import { workflowGrant } from '../grants/workflow.ts'
import { clip } from '../../shared/text.ts'
import { noteConfirm, nodeTitle } from '../../shared/flow/run.ts'

import { detectVcs } from '../vcs/detect.ts'
import { gatedRunAgent } from './runner.ts'
import { listIntegrations } from '../integrations.ts'
import { log } from '../log.ts'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { placedFiles } from '../attachments.ts'
import { projectDocRoot } from '../docs/root.ts'
import { projectFormat } from '../file-format.ts'
import { gitHasRemote, reviewDiff } from './git.ts'
import { reviewScope } from './review-since.ts'
import { reviewFrom } from './review-base.ts'
import { saveHandoffFile } from './handoff-file.ts'
import { searchExcludeOf } from '../../shared/search-exclude.ts'
import { codeIndexToolsFor, ideMcpServersFor } from '../mcp-catalog/code-index.ts'
import { currentTestSteps } from '../../shared/test-steps.ts'
import { steers, waitChat } from './steering.ts'
import { t } from '../../shared/i18n.ts'
import { ownFiles, taskChanges } from '../own-changes.ts'
import { p4ReviewDiff } from '../p4-review-diff.ts'
import { gitSemantic, p4Semantic } from './review-semantic.ts'
import { yieldApiSlot } from './api-gate.ts'
import { fileIndexRun } from '../file-index/agent-tool.ts'
import { findCodeRun } from '../capability-router/find/run.ts'
import { noteRouteOn } from '../capability-router/tag-route.ts'
import { fileIndexSettingsOf } from '../../shared/file-index/types.ts'
import { turnExtra } from './turn-extra.ts'
import { customToolsFor } from '../custom-tools/agent.ts'
import { vcsStatusFor } from '../vcs/status.ts'
import { withBaselineDiff } from '../vcs/baseline.ts'
import { pushAnswer } from '../../shared/grants/store.ts'

/**
 * 这次执行里能用的授权：项目设置的推送策略、这个对话里用户已经做过的选择、
 * 本机已经装好并登录的外部工具（gh、cloudflared 等）。列进提示词，模型不用重新探测
 */
async function taskPolicy(ctx: RealContext): Promise<EngineHost['policy']> {
  const views = await listIntegrations().catch(() => [])
  // cherry-pick 目标只对 Git / P4 项目有意义：按项目目录现在的版本管理说清怎么搬（目录换了类型就不提）
  const targets = ctx.project.cherryPickTargets ?? []
  const vcs = ctx.project.path ? (await detectVcs(ctx.project.path).catch(() => null))?.vcs : undefined
  // Git 仓库没配远端：没有地方可推。不探的话「问一次」的项目会在每次合回后弹推送授权卡（2026-11-03 真实 API 实测）
  const noRemote = vcs === 'git' && !(await gitHasRemote(ctx.project.path).catch(() => true))
  return {
    push: ctx.project.gitPolicy ?? 'ask',
    ...(noRemote && { noRemote: true }),
    // 用户对推送的回答（task.grants 里的 push:remote）不在这一刻定死：getter 现取，回答记上之后保活的下一条消息（nextPrompt 重拼）才看得到
    get answered() {
      return pushAnswer(ctx.task)
    },
    tools: views.filter((v) => v.installed && v.authed).map((v) => v.name),
    ...(targets.length && (vcs === 'git' || vcs === 'p4') ? { cherryPick: { vcs, targets } } : {}),
    ...(vcs && { vcs }),
    docs: await projectDocRoot(ctx.project.path, ctx.agents, vcs ?? 'none'),
    // P4 / SVN 以外的项目文档根也由面板给，和查模块文档同一个算法（不然「文档」会按 P4 用的参数写到项目外）
    ...(vcs !== 'p4' &&
      vcs !== 'svn' &&
      ctx.project.path && { docRoot: await docRootOf(ctx.project.path, ctx.agents) }),
    // 协调器定位模块用：只给项目里的顶层对话
    ...(!ctx.task.parentTaskId && ctx.project.path && { modules: await moduleIndexText(ctx.project.path, ctx.agents) }),
  }
}

/** 评审差异太长时把完整差异存进交接目录，提示词里只给文件列表和路径 */
async function keepLongDiff(
  taskId: string,
  d: { snapshot: string; head?: string; stat: string; diff: string; full: string },
  semantic = '',
) {
  const kept = { snapshot: d.snapshot, head: d.head, stat: d.stat, semantic }
  if (d.diff || !d.full) return { ...kept, diff: d.diff }
  const dir = path.join(HANDOFF_DIR, taskId)
  await mkdir(dir, { recursive: true })
  const file = path.join(dir, `review-${d.snapshot.slice(0, 12) || Date.now()}.diff`)
  await writeFile(file, d.full)
  return { ...kept, diff: '', file }
}

/** 真实执行一轮：调度交给执行引擎，调用 Agent 时启动对应 CLI */
export async function runRealTurn(ctx: RealContext) {
  // P4 工作区由面板取 p4 diff 交给评审（Git 走快照差异，其余只列文件）
  const vcs = ctx.isGit || !ctx.project.path ? undefined : (await detectVcs(ctx.project.path).catch(() => null))?.vcs
  ctx.task.simulated = false
  // ADR 0020：这一轮的计划提醒（滞后 / 新输入没跟着改）由 engine 的 planPart 写进提示词；
  // 服务端在这里留一条日志，方便事后确认「到底提醒过没有」。新输入的提醒只算一次：
  // 这一轮结束后记下「提醒过这次输入」，同一个要求不会每轮重复追问（对话选择「不改计划、说明一句」时尤其需要）
  const plan = activePlan(ctx.task)
  const unhandled = plan ? inputUnhandled(plan) : undefined
  // 本轮提醒的是「这一次输入」：轮中随时可能又来新消息（deliver 会更新 lastInputAt），
  // 轮末不能再读 lastInputAt，否则会把没提醒过的那次也标成已提醒（评审 R2）
  const noticedInput = unhandled !== undefined ? plan?.lastInputAt : undefined
  const notice = planNotice(ctx.task)
  if (notice) log.warn('plan', '计划需要对话收口，已写进这一轮的提示词', { task: ctx.task.id, notice })
  // 这一轮弹出的推送授权卡：这一轮结束时还没回答就作废（等着它的 CLI 已经不在了）
  const ownAsks = new Set<string>()
  await runEngineTurn({
    task: ctx.task,
    agents: ctx.agents,
    workflows: ctx.workflows,
    workflow: ctx.workflow,
    prompt: ctx.prompt,
    policy: await taskPolicy(ctx),
    resume: ctx.resume,
    // getter：预热的进程收到第一条消息后就不算预热了，引擎收尾时要看到现在的值
    get prewarm() {
      return ctx.prewarm
    },
    prewarmFrom: ctx.prewarmFrom,
    prewarmTurnDoneAt: ctx.prewarmTurnDoneAt,
    changed: ctx.changed,
    newId: ctx.newId,
    // Bug 诊断报告交上来时取代码快照、核对原文（shared/bug/quotes.ts）
    // 环境（操作系统、分支、最近提交…）取用户的项目目录，交第一份报告时面板自己采集（shared/bug/env.ts）
    bugSource:
      ctx.task.bug?.kind === 'report'
        ? bugSource(
            () => workDirOf(ctx.task, ctx.project),
            ctx.task.baseRef,
            () => collectBugEnv(ctx.project.path, bugWho(ctx)),
          )
        : undefined,
    // 项目设置优先、没设时跟随全局：默认 UTF-8 无 BOM + LF
    fileFormat: projectFormat(ctx.project, ctx.settings),
    // 项目设置里的搜索排除清单（项目填的 + 内置默认），写进提示词的搜索段
    searchExclude: searchExcludeOf(ctx.project),
    searchInGit: ctx.isGit,
    // 项目能用的代码索引 MCP 工具：提示词不再列它们（find 由面板路由），这里顺带把各服务的工具表问进缓存，第一次 find 不用现等
    codeIndexTools: await codeIndexToolsFor(ctx.project, workDirOf(ctx.task, ctx.project)).catch(() => []),
    // 接了 JetBrains IDE 的 MCP 服务时补上 projectPath 和 execute_tool 的写法（IDE 只认项目目录之内的路径、只认 --参数名 值）
    ideMcpServers: await ideMcpServersFor(ctx.project, workDirOf(ctx.task, ctx.project)).catch(() => []),
    // 项目文件索引（find 工具找文件那一半）：项目开着索引才给
    fileIndex:
      ctx.project?.id && ctx.project.path && fileIndexSettingsOf(ctx.project).enabled
        ? fileIndexRun({
            projectId: ctx.project.id,
            projectPath: ctx.project.path,
            workDir: workDirOf(ctx.task, ctx.project),
            exclude: searchExcludeOf(ctx.project),
          })
        : undefined,
    // find 工具查代码（ADR 0081 能力路由）：在项目里就给；文本兜底先用本机 rg，没有 rg 时项目开着文件索引才逐个读文件
    findCode:
      ctx.project?.id && ctx.project.path
        ? findCodeRun({
            projectId: ctx.project.id,
            projectPath: ctx.project.path,
            workDir: workDirOf(ctx.task, ctx.project),
            taskId: ctx.task.id,
            indexOn: fileIndexSettingsOf(ctx.project).enabled,
            exclude: searchExcludeOf(ctx.project),
          })
        : undefined,
    // find 实际走的路挂到工具行上（卡片耗时旁的小标）
    noteRoute: noteRouteOn(ctx.task, () => ctx.changed()),
    // 自建工具（ADR 0082）：项目的和全局的；不在项目里只有全局的。授权卡、保存弹窗跟着这一轮
    customTools: await customToolsFor(
      ctx,
      {
        projectId: ctx.project?.id || undefined,
        projectRoot: ctx.project?.path || undefined,
        workDir: ctx.project?.path ? workDirOf(ctx.task, ctx.project) : undefined,
        docRoot: ctx.project?.path ? await docRootOf(ctx.project.path, ctx.agents).catch(() => undefined) : undefined,
      },
      ownAsks,
    ).catch(() => undefined),
    // 版本管理状态一览（vcs_status，server/vcs/status.ts）：项目里才有，每次现问 Git / P4
    vcsStatus: ctx.project?.path ? vcsStatusFor(ctx.task, workDirOf(ctx.task, ctx.project)) : undefined,
    workflowCatalog: ctx.workflowCatalog,
    resolveWorkflow: ctx.resolveWorkflow,
    // 项目要求改了代码先跑测试步骤再结束（A3）：end_turn 记成做完前核对；没开只记完成依据、不拦
    verifyGate: ctx.project?.requireVerify ? { steps: currentTestSteps([], ctx.project) } : undefined,
    // 工具调用之外的完成依据：插件工具报的改动和验证；开了门禁时再补命令改的文件（快照差）
    turnExtra: () => turnExtra(ctx.task, workDirOf(ctx.task, ctx.project), !!ctx.project?.requireVerify),
    listConversations: ctx.listConversations,
    childNews: ctx.childNews,
    createConversation: ctx.createConversation,
    sendToConversation: ctx.sendToConversation,
    // 全局规则、目标在 run.ts 里是 getter（现取父对话的）：这里也转成 getter，别在建 host 时求值成快照
    get rules() {
      return ctx.rules
    },
    get goal() {
      return ctx.goal
    },
    takeInbox: ctx.takeInbox,
    messageParent: ctx.messageParent,
    claimFiles: ctx.claimFiles,
    releaseFiles: ctx.releaseFiles,
    childIsolation: ctx.childIsolation,
    worktreeHome: ctx.worktreeHome,
    branch: ctx.branch,
    // 收尾种类在 run.ts 里是 getter（按现在的推送授权算）：保活中用户点了「允许」，下一条消息就带上推送收尾
    get wrapUp() {
      return ctx.wrapUp
    },
    p4Split: ctx.p4Split,
    cherryPick:
      ctx.cherryPick &&
      ((input, signal) => ctx.cherryPick!(input, (info) => cherryPickGrant(ctx, info, ownAsks, signal))),
    submitMerge: ctx.submitMerge,
    isolated: ctx.isolated,
    childReview: ctx.childReview,
    finishChild: ctx.finishChild,
    runs: ctx.runs,
    ueBuild: ctx.ueBuild,
    peers: ctx.peers,
    messagePeer: ctx.messagePeer,
    verify: ctx.verify,
    beginEdit: ctx.beginEdit,
    inlineEdit: ctx.inlineEdit,
    runBackground: ctx.runBackground,
    awaitJobs: ctx.awaitJobs,
    awaitPending: ctx.awaitPending,
    cliTodos: ctx.cliTodos,
    chatMemory: ctx.chatMemory,
    checkBackground: ctx.checkBackground,
    stopBackground: ctx.stopBackground,
    forwardSpawn: ctx.forwardSpawn,
    convWait: ctx.convWait,
    onOrchestra: ctx.onOrchestra,
    beforeEnd: ctx.beforeEnd,
    lessons: ctx.lessons,
    experience: ctx.experience,
    runAgent: (call) => gatedRunAgent(ctx, ctx.op && !call.step ? { ...call, op: ctx.op } : call),
    yieldSlot: (stepId, wait) => yieldApiSlot(ctx, stepId, wait),
    signal: ctx.signal,
    stopReason: ctx.stopReason,
    // 对话等子任务时用户发来的消息：马上开一轮回复
    waitChat: ctx.task.mode !== 'workflow' ? (signal) => waitChat(ctx.task, signal, ctx.changed) : undefined,
    // 编排工具的传话：交给正在跑的那个节点（CLI 支持执行中补充时），交不了由引擎放进它的收件箱
    steer: async (stepId, text) => {
      for (const s of steers.get(ctx.task.id) ?? [])
        if (s.step === stepId && (await s.steer(text))) {
          s.accepted()
          return true
        }
      return false
    },
    // 停止任务时不再等，节点停在这里，继续执行时重新确认。
    // 工作流运行：等确认时阶段是「等确认」（父对话的工作流栏据此亮确认按钮），回答记进决定记录
    confirm: async (step, text) => {
      const f = ctx.task.flowRun
      // 运行停着时父对话已经代答了：回到确认就直接用那个回答，不再弹卡片
      const pre = f?.preAnswer
      if (f && pre) {
        f.preAnswer = undefined
        noteConfirm(f, nodeTitle(ctx.task, step), pre, 'parent')
        f.delegated = undefined
        ctx.changed(true)
        return pre
      }
      if (f) [f.phase, f.delegated] = ['confirm', undefined]
      const r = await panelRequest(ctx, {
        step: step.id,
        agentId: step.agentId,
        kind: 'confirm',
        title: t('「{title}」完成了，看一下结果再继续', { title: step.title }),
        // 审阅弹窗按文档渲染整段结果、还要在上面标注，截得太短看不全
        detail: clip(text, 40000),
        // 交了阶段报告：弹窗按它分区排版、决策画成勾选、能切版本（shared/flow/stage-report.ts）
        ...(step.submitted?.reports?.length && { reports: step.submitted.reports }),
      })
      if (f && r) noteConfirm(f, nodeTitle(ctx.task, step), r, f.delegated ? 'parent' : 'user')
      return r
    },
    askPush: (info) => askPushRequest(ctx, info, ownAsks),
    requestOverride: (input) => overrideRequest(ctx, input, ownAsks),
    gateDeny: (gate, name, target, reason) => gateDeny(ctx.task, gate, name, target, reason),
    grantWorkflow: (info) => workflowGrant(ctx, info, ownAsks),
    // 节点验收到上限还没通过（shared/engine/review-loop.ts）：用户的指令优先，问用户放行还是再改一轮
    reviewLimit: async (step, info) => {
      const r = await panelRequest(
        ctx,
        {
          step: step.id,
          agentId: step.agentId,
          kind: 'tool',
          purpose: 'override',
          title: t('「{title}」验收 {round} 轮还没通过：按现状通过往下走，还是再改一轮？', {
            title: step.title,
            round: info.round,
          }),
          detail: [
            clip(info.feedback, 6000),
            t('「再改一轮」把这些意见交回节点改一次，改完还不过会再问你；要停下自己看，点停止。'),
          ].join('\n\n'),
          allowLabel: t('按现状通过'),
          denyLabel: t('再改一轮'),
        },
        ownAsks,
      )
      return r ? (r.allow ? 'pass' : 'again') : null
    },
    // 先建模块文档再开子对话（ADR 0048）：只有项目顶层对话建子对话，文档根按项目设置算
    moduleDocs: ctx.task.parentTaskId
      ? undefined
      : (modules) => lookupModuleDocs(ctx.project.path, ctx.agents, modules),
    // 版本管理外的文件（改前留了底的）接在版本管理的差异后面（server/vcs/baseline.ts）
    reviewDiff: withBaselineDiff(
      ctx.task.id,
      ctx.project.path,
      ctx.isGit
        ? async (since, files, base) => {
            // 点名了和哪个分支比（用户发「/review 分支」、看还没提交的改动）：取全部改动，不只这个对话改过的
            const start = ctx.task.parentTaskId ? ctx.task.baseRef : ''
            const from = !since && base ? await reviewFrom(ctx.project.path, base, start) : since
            if (base && !from) return null
            // 没点名文件时只取这个对话改过的（和「更改」面板一致）：对话开始前就没提交的改动不算它的，不交给评审
            const own = since
              ? await reviewScope(ctx.project.path, ctx.task, since, files)
              : (files ??
                (from
                  ? undefined
                  : (await taskChanges(ctx.project.path, ctx.task).catch(() => null))?.map((c) => c.path)))
            const d = await reviewDiff(ctx.project.path, ctx.task.baseRef, from, own, placedFiles(ctx.task))
            if (!d) return null
            // 二进制文件（表格、插件认领的扩展名）换成语义差异；整理出错只少这一节，不拦评审
            const semantic =
              d.stat && d.snapshot
                ? await gitSemantic(ctx.project.path, d.from, d.snapshot, own, ctx.project).catch(
                    (e: unknown) => `## 二进制文件的语义差异\n整理出错：${(e as Error).message}`,
                  )
                : ''
            return keepLongDiff(ctx.task.id, d, semantic)
          }
        : vcs === 'p4'
          ? // P4 没有快照，说不清上一轮评审之后改了什么：每次都给整份（以后怎么接上见 server/exec/review-since.ts）
            async (_since, files) => {
              const own = files ?? [...ownFiles(ctx.task, ctx.project.path)]
              const d = await p4ReviewDiff(ctx.project.path, own)
              const semantic = d.stat
                ? await p4Semantic(ctx.project.path, own, ctx.project).catch(
                    (e: unknown) => `## 二进制文件的语义差异\n整理出错：${(e as Error).message}`,
                  )
                : ''
              return keepLongDiff(ctx.task.id, d, semantic)
            }
          : undefined,
    ),
    saveHandoff: (step, text) => saveHandoffFile(ctx.task.id, step, text),
    // 两边同名的能力一个都不能漏接：EngineHost 上多数是可选字段，漏一行照样编译得过、单测也过，
    // 只是工具和提示词悄悄没了（2026-12-23 试过一次删掉 44 行都没有报错）。加了这行，漏接在类型检查时就报缺哪个
  } satisfies EngineHost & Record<keyof RealContext & keyof EngineHost, unknown>).finally(() =>
    dropOwnRequests(ctx.task, ownAsks),
  )
  if (noticedInput && plan) {
    plan.inputNotedAt = noticedInput
    ctx.changed()
  }
}
