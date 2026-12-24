import { withProjectParams } from '../../shared/builtin/core.ts'
import { randomUUID } from 'node:crypto'

import { Task, type Agent, type Attachment, type DeliveryHow, type TaskMessage } from '../../shared/schema.ts'
import { projectWithLessons } from '../projects/lessons.ts'
import { withConvLessons } from '../knowledge/agent-record.ts'
import { taskWorkflows } from '../../shared/flow/index.ts'
import { releaseAskFirst } from '../../shared/plan/ask-first.ts'
import { beginRun, dropEndNotes, trackWait, taskDeleted, withAttachments } from '../../shared/task.ts'
import { withTaskModel } from '../../shared/tasks/run.ts'
import { settledTodos, turnRole } from '../../shared/conv-mode.ts'
import { agentRun, defaultCli } from '../../shared/settings.ts'
import { getCli } from '../../shared/clis.ts'
import { expandSlash } from '../slash.ts'

import { getSettings } from '../settings.ts'
import { detectClis } from '../detect.ts'
import { gitHead, gitNumstat } from '../exec/git.ts'
import { stalledTurn } from '../exec/stall-watch.ts'
import { deliverWait, recheckWait, steerTask } from '../exec/steering.ts'
import { runRealTurn } from '../exec/real-turn.ts'
import { type RealContext } from '../exec/real-context.ts'
import { makeAlert } from '../../shared/alerts.ts'
import { holdForNextTurn, markHeld, takeHeld } from '../exec/delivery.ts'
import { resetIdleCountdown } from '../presence.ts'
import type { Live } from './types.ts'
import { placedFiles } from '../attachments.ts'
import { isBigProject, refillSpareDeps } from '../exec/worktree.ts'
import { log } from '../log.ts'
import { sourceHeader } from '../../shared/peer-message.ts'
import { taskLog } from './log.ts'
import { t } from '../../shared/i18n.ts'
import { TaskBusyError, isolated, wrapUpFrom, wrapUpProbe } from './helpers.ts'
import type { TasksScope } from './scope.ts'
import { createSpawnChild } from './spawn-child.ts'
import { dropWrapRequest } from './children/wrap-request.ts'
import { reopenChild } from '../../shared/children/unaccepted.ts'
import { conversationCaps, type TurnCapsCtx } from './turn-caps-conv.ts'
import { failRun, settleRun, type SettleCtx } from './run-settle.ts'
import { vcsCaps } from './turn-caps-vcs.ts'
import { buildCaps } from './turn-caps-build.ts'
import { knowledgeCaps } from './turn-caps-knowledge.ts'
import { readTask } from './read.ts'
import { keepRunState, keepTurn } from './slot.ts'

/**
 * 对话的执行：开始一轮（拼角色、项目、工作流、CLI 上下文，接 Orchestra 和面板工具）、接着说（followUp）、消息交付（插话 / 交给正在跑的 CLI / 排到这一轮结束后）、卡住重开。
 */
/**
 * 这条输入给对话一次新的推进机会（推进次数清零，ADR 0041）：用户亲自发的，或父对话交代的新任务（有新内容）。
 * 其他对话、子对话汇报、面板消息、父对话的状态询问不算：外部输入只改计划，计划变了指纹自然会变
 */
const freshChance = (m: { panel?: unknown; child?: unknown; peer?: { rel: string; kind: string } }) =>
  !m.panel && !m.child && (!m.peer || (m.peer.rel === 'parent' && m.peer.kind === 'task'))

export function createRun(sc: TasksScope) {
  const { checkCollisions, spawnChild, spawnChildOf } = createSpawnChild(sc)

  /** 开始一轮。没开起来（项目、设置读不出来）时把「执行中」还原、让出执行位，再把错误抛给调用方 */
  async function start(...args: Parameters<typeof begin>) {
    const { task } = args[0]
    const undo = keepRunState(task)
    // 撤光以后收掉的，不管从哪条路又跑起来（继续执行、重试、额度恢复自动继续、压缩）都先重新打开、重建分支：
    // 它的分支记着「丢弃」，直接跑会改到父对话的目录里。发消息的在 followUp 里已经打开过
    if (!args[6] && task.child?.droppedAt) {
      reopenChild(task)
      sc.reportedDone.delete(task.id)
      sc.reportedState.delete(task.id)
    }
    try {
      return await begin(...args)
    } catch (e) {
      undo()
      sc.release(args[0])
      throw e
    }
  }

  async function begin(
    entry: Live,
    prompt: string,
    first: boolean,
    agents: Agent[],
    op?: RealContext['op'],
    resume = false,
    prewarm = false,
  ) {
    const task = entry.task
    const before = task.status
    // 开了新的一轮：上次的停止不再挡自驱（见 drive.ts 的 noteStop）
    if (!prewarm) sc.clearStop(task.id)
    taskLog(task.id, prewarm ? '启动（预热）' : resume ? '启动（继续执行）' : first ? '启动（新对话）' : '启动', {
      from: before,
      op: op || undefined,
      prompt: prewarm ? undefined : prompt.trim().slice(0, 80),
    })
    // 还只是预热着。收到第一条消息后就是正式的一轮：出错、停下照常写给用户，不恢复成预热前的样子
    let warming = prewarm
    const beforeStop = task.stopReason
    const beforeUpdatedAt = task.updatedAt
    const beforeTurnDoneAt = task.turnDoneAt ?? ''
    // 先标成执行中，接口返回时页面就能开始轮询
    entry.task.status = 'running'
    // working 只表示 CLI 真的在处理这一轮；预热和等下一句时页面按空闲显示
    entry.task.working = !prewarm
    entry.task.awaitingUser = false
    entry.task.prewarming = prewarm
    entry.prewarmFrom = prewarm ? before : undefined
    // 新的一轮开始（自动继续、用户重试或发消息）：在等额度恢复的那次等待作废
    if (!prewarm && entry.task.quotaResume?.until)
      entry.task.quotaResume = { ...entry.task.quotaResume, until: undefined }
    // 对话新的一轮从 0 开始显示速度，接口返回时页面不会还停在上一轮的数字上
    const active = entry.task.mode !== 'workflow' ? entry.task.usage.agents[entry.task.agentId] : undefined
    if (active) {
      active.tps = 0
      active.lastTps = 0
    }
    beginRun(entry.task)
    const [settings, found] = await Promise.all([
      getSettings(),
      task.projectId ? sc.deps.projects.get(task.projectId) : sc.chatWorkspace(task.id),
    ])
    // 项目里给必备角色填的参数当作这个项目里的默认值（对话、节点、派出去的子 Agent 都按它）
    agents = withProjectParams(agents, found ?? undefined)
    if (task.projectId) await sc.ensureChildWorktree(entry, found)
    // 独立分支的工作区被回收后又继续（父对话交给子对话、面板重启后续接）：先建回来，再按新目录执行
    const restoreErr = !prewarm && found ? await sc.restoreWorktree(entry.task, found) : ''
    // 独立分支执行时，Agent 在任务自己的工作目录里改，不碰项目目录；
    // 子对话不建独立分支，和父对话用同一个目录（父对话在独立分支里时就是父的那个目录）
    const dir = found ? await sc.taskDir(task).catch(() => found.path) : ''
    // 这一轮可能会开独立分支（还没开、要改文件时才开）：先在后台备一份依赖副本，真开的时候改名拿走，不用当场等十几秒复制
    if (dir && entry.task.wantsWorktree && !isolated(entry.task) && !prewarm) void refillSpareDeps(dir)
    // 真正拼进提示词的是 runner 里的 ctx.project.lessons（见 server/exec/runner.ts 的 lessonsPrompt 调用）：
    // 必须在这里挂上「文件 + 旧 JSON」的合并结果，否则写文件后项目 JSON 被清空，新会话的教训段会整段消失
    let project = found
    if (found && task.projectId) {
      const withLessons = await projectWithLessons(found, agents)
      // 这个对话自己记下、还没被用户收下的教训也拼进提示词（第 8 条：只在记下它的对话里生效）
      withLessons.lessons = await withConvLessons(
        task.projectId,
        withLessons.lessons ?? [],
        task.parentTaskId || task.id,
      )
      project = dir && dir !== found.path ? { ...withLessons, path: dir } : withLessons
    } else if (found && dir && dir !== found.path) project = { ...found, path: dir }
    const parentTask = task.parentTaskId ? ((await readTask(sc, task.parentTaskId)) ?? undefined) : undefined
    // 全局规则、目标存在谁身上：顶层对话是自己，子对话是父对话。父对话在执行位上时那份最新（落盘的可能还没写），
    // 不在时取存储里已经读进内存的那份（/rule、改目标都会写回存储），都没有才用这一轮开始时读的
    const ruleOwner = () =>
      task.parentTaskId
        ? (sc.live.get(task.parentTaskId)?.task ?? sc.store.known(task.parentTaskId) ?? parentTask)
        : entry.task
    const rootId = task.parentTaskId || task.id
    // 父对话在对话设置里给子对话定了 CLI / 模型 / 思考强度：子对话的角色按它跑。
    // 换了 CLI 时角色原来的模型、强度是另一个 CLI 的，没另外指定就用新 CLI 的默认
    const childRun = parentTask?.childRun
    if (childRun && (childRun.cli || childRun.model || childRun.effort))
      agents = agents.map((a) => {
        if (a.id !== task.agentId) return a
        const cli = childRun.cli || a.cli
        const same = cli === a.cli
        return {
          ...a,
          cli,
          model: childRun.model || (same ? a.model : ''),
          effort: childRun.effort || (same ? a.effort : ''),
        }
      })
    // 这一轮启动时的选择，用来判断执行中用户有没有换 CLI/模型/强度。
    // 不用 Agent 角色的对话（agentId 为空）按默认 Agent 的配置算，CLI、模型取任务里选的那一套
    // Chat 页选的角色被删了也按内置助手的配置算（和 runner 的 turnRole 同一个口径）
    const startAgent = turnRole(task, agents, task.agentId)
    const startedRun = startAgent ? agentRun(withTaskModel(startAgent, task), settings) : undefined
    // 项目里用分派角色（协调器）的顶层对话就是父对话：分诊、派单，只做护栏内的就地微改动
    const coordinatorRole = !task.parentTaskId && !!task.projectId && !!startAgent?.canDelegate
    // UE 项目（目录里有 .uproject）的编译归父对话：子对话申请，父对话按申请占位编译
    const ueProject = task.mode !== 'workflow' && !!found?.path && (await isBigProject(found.path).catch(() => false))
    const ueRole = !ueProject ? undefined : task.parentTaskId ? 'child' : coordinatorRole ? 'parent' : undefined
    let last = 0
    /**
     * 落盘。now：对话消息立即写，不等 400ms 合并窗口——关键节点（changed(true)、这一轮结束/失败/停止）
     * 用它，面板被强杀时不会丢最后一段。keepUpdatedAt：预热收尾要保留原来的列表时间
     */
    /** 这一轮已经报过写盘失败：磁盘满时每次落盘都会失败，只在对话里报一次，恢复后再失败再报 */
    let saveErrorShown = false
    const flush = (keepUpdatedAt = false, now = false) =>
      // 已被面板放弃的执行（见 keepalive.ts 的 abandonLive）：状态已经按停止落过盘，新的一轮可能已经开了，不再写旧快照
      (entry.orphaned ? Promise.resolve() : sc.store.update(task.id, entry.task, { keepUpdatedAt, now })).then(
        () => {
          saveErrorShown = false
        },
        (e) => {
          log.error('task', '保存任务失败', { task: task.id, error: (e as Error).message })
          if (saveErrorShown) return
          saveErrorShown = true
          // 写盘失败只写日志的话，对话在内存里照常跑，重启后这段全丢而用户毫不知情：在对话里如实报出来
          entry.task.messages.push({
            id: randomUUID(),
            role: 'system',
            agentId: '',
            step: '',
            text: t('保存对话失败，这之后的内容重启面板后可能丢失：{error}', { error: (e as Error).message }),
            tools: [],
            error: true,
            alert: makeAlert('error', (e as Error).stack ?? (e as Error).message, 'panel'),
            at: new Date().toISOString(),
          })
          entry.rev++
        },
      )
    const changed = (f?: boolean) => {
      entry.task.updatedAt = new Date().toISOString()
      trackWait(entry.task)
      entry.rev++
      // 对话的 CLI 回复完会常驻等下一句，不等进程结束：第一次回复完就起标题
      if (entry.task.turnDoneAt) sc.nameOnce(entry.task, startedRun?.cli ?? '')
      // 流式输出时最多每 3 秒落盘一次，关键节点（节点开始/结束、调用完成、提问、等用户决定、这一轮收尾）
      // 都走 changed(true) 立即落盘（消息文件也不走合并窗口），所以节流只影响正在输出途中的中间态。
      // 从 1 秒放宽到 3 秒：指纹已经是增量的（见 task-store 的 createStampTracker），
      // 但整份 messages 的序列化还是 O(全部消息)，3 秒一次把这个成本降下来，
      // 代价是面板被强杀时最多丢 3 秒的流式输出（正常结束、失败、停止都还会立即写一次）。
      if (f || Date.now() - last > 3000) {
        last = Date.now()
        void flush(false, f === true)
      }
    }
    log.info('task', first ? '开始执行任务' : '继续执行任务', {
      task: task.id,
      title: task.title,
      project: found?.name,
      workflow: task.workflowId,
    })
    const allWorkflows = await sc.deps.workflows.list()
    // 项目对话的子对话默认用项目的工作流；独立聊天没有项目工作流
    const defaultWf = project?.id ? ((await sc.projectWorkflow(project)) ?? undefined) : undefined
    const run = (async () => {
      // 项目被删掉后任务还在，这时没有目录可以执行
      if (!project) throw new Error(t('任务所属的项目已经不存在'))
      // 工作区建不回来就别再跑下去了：runRealTurn 里只会报「项目目录不存在」，用户不知道该怎么办
      if (restoreErr) throw new Error(restoreErr)
      if (first) entry.task.baseRef = await gitHead(project.path).catch(() => '')
      const snapshot = await gitNumstat(project.path, entry.task.baseRef, placedFiles(entry.task)).catch(() => null)
      if (first) entry.task.baseline = snapshot ?? {}
      // 收尾要的工作区探测只做一次；收尾种类本身按现在的推送授权现算（见下面的 wrapUp getter）
      const wrapProbe = await wrapUpProbe(entry.task, project.path, project.gitPolicy)
      const caps: TurnCapsCtx = {
        sc,
        entry,
        task,
        project,
        found,
        agents,
        settings,
        dir,
        rootId,
        coordinatorRole,
        ueProject,
        ueRole,
        startAgent,
        changed,
        spawnChild,
      }
      await runRealTurn({
        task: entry.task,
        agents,
        // 用任务创建时存下的工作流：之后改了、删了工作流都不影响这个任务
        ...taskWorkflows(entry.task, allWorkflows),
        project,
        settings,
        clis: await detectClis(),
        prompt,
        signal: entry.abort.signal,
        // 停下这一轮的原因：engine 收尾时按它决定写「已暂停」还是写清是谁结束的（见 StopReason）
        stopReason: () => entry.stopReason,
        // 开始保活（CLI 停在等下一句）时把回收计时从现在起算满一整段
        onKeepAlive: (taskId) => {
          // 执行期间计时器被 busy 挡回去过，不重置会提前收掉刚空下来的会话
          resetIdleCountdown(taskId)
        },
        changed,
        newId: randomUUID,
        isGit: snapshot !== null,
        op,
        resume,
        get prewarm() {
          return warming
        },
        onFirstMessage: () => (warming = false),
        prewarmFrom: before,
        prewarmTurnDoneAt: beforeTurnDoneAt,
        workflowCatalog: () => (defaultWf ? sc.workflowCatalog(project, allWorkflows, defaultWf) : []),
        resolveWorkflow: (id) => (project?.id ? sc.planWorkflow(project, allWorkflows, defaultWf, id) : undefined),
        // 全局规则和目标：父对话自己的，子对话用父对话的。写成 getter 每次拼提示时现取：CLI 保活时下一条消息
        // 由 engine 的 nextPrompt 按当前状态重拼，取一次的快照会让保活期间新发的规则、改的目标一直进不来
        //（实时推送只送给正在执行的子对话，停在等下一句的收不到）
        get rules() {
          return (ruleOwner()?.rules ?? []).map((r) => r.text)
        },
        get goal() {
          return ruleOwner()?.goal || ''
        },
        childIsolation: found?.childIsolation,
        // getter：保活中用户在推送授权卡上点了「允许」，下一条消息的提示词和计划就带上推送收尾
        //（取一次的快照要等下次重开进程才看得到，见 docs/lessons/prompts.md「拼的时候读现值」）
        get wrapUp() {
          return wrapUpFrom(entry.task, wrapProbe, project?.gitPolicy)
        },
        // 这一轮的 CLI 自带待办会不会被面板显示：Chat 模式的提示词据此决定怎么说计划（CLI 定义的 todos）
        cliTodos: !!startedRun && !!getCli(startedRun.cli)?.todos,
        // 按能力分组拼好的宿主能力（server/tasks/turn-caps-*.ts）：只放普通值和函数，要现取的 getter 留在上面
        ...(await conversationCaps(caps)),
        ...(await vcsCaps(caps)),
        ...(await buildCaps(caps)),
        ...(await knowledgeCaps(caps)),
      })
    })()
    const settle: SettleCtx = {
      sc,
      entry,
      task,
      get prewarm() {
        return warming
      },
      before,
      beforeStop,
      beforeUpdatedAt,
      beforeTurnDoneAt,
      startAgent,
      startedRun,
      settings,
      flush,
      checkCollisions,
    }
    // 出错和收尾在 run-settle.ts
    const settled = run.catch((e) => failRun(settle, e)).finally(() => settleRun(settle))
    // 面板放弃这份执行时 done 马上结束：等它的人不用陪着卡住的引擎一直等（见 keepalive.ts 的 abandonLive）
    entry.done = entry.abandoned ? Promise.race([settled, entry.abandoned]) : settled
    return entry.task
  }

  /**
   * 工作流里输入的「/命令」：节点和追加要求都用默认 CLI，按它把命令、Skill 展开成普通的要求。
   * 没有展开（不是命令、找不到）时返回空
   */
  async function expandForWorkflow(tk: Pick<Task, 'mode' | 'worktree' | 'projectId' | 'id'>, text: string) {
    if (tk.mode !== 'workflow' || !text.trim().startsWith('/')) return ''
    const out = await expandSlash(text, defaultCli(await getSettings()), await sc.taskDir(tk), false).catch(() => text)
    return out === text ? '' : out
  }

  /**
   * 发一条追加要求。msg 为空时取这一轮结束后要接着处理的那条（CLI 执行中收不下的消息）。
   * recorded：这条消息已经在对话里了（执行中收到时就记下了），不要再加一条。
   * placed：附件已经拷进任务目录的那一份（只给 CLI）；记进对话的永远是 msg.attachments 里的原路径。
   */
  async function followUp(
    id: string,
    msg?: {
      text: string
      attachments: Attachment[]
      placed?: Attachment[]
      recorded?: boolean
      panel?: TaskMessage['panel']
      /** 子对话状态上报、收尾请求：是哪个子对话、什么状态（见 TaskMessage.child） */
      child?: TaskMessage['child']
      /** 另一个对话发来的：界面画成「接收消息」（见 TaskMessage.peer） */
      peer?: TaskMessage['peer']
      /** 交给 CLI 的内容和对话里显示的不一样时（例如重启卡住的 CLI 时补上没被处理的那条）：交给 CLI 的这份 */
      prompt?: string
      /** 这条消息是怎么交给 CLI 的：新记一条时直接写上去，界面据此说「排到下一轮」这类事实（见 DeliveryHow） */
      delivery?: DeliveryHow
      /**
       * 页面生成的 id：点发送时它已经在本地按这个 id 插了一条「待认领」的消息，
       * 这里沿用它，推送和响应到达时按 id 换成真实的一份，不会出现两条
       */
      messageId?: string
      /** 用户点的是「审查改动」：只是要看一遍，计划停在「先问用户」的不解除（shared/plan/ask-first.ts） */
      review?: boolean
      /** 停下时独立分支里还有没提交的改动（见 stopWorktreeNote）：父对话里那一行直接写几个文件、目录在哪 */
      worktree?: TaskMessage['worktree']
      /** 面板在父对话里自动画出的子对话总结卡（见 TaskMessage.summaryCards） */
      summaryCards?: TaskMessage['summaryCards']
    },
  ) {
    // 上一次收尾还在删独立分支的目录：等它结束再继续，不然它会在重建之后把新目录和同名分支删掉
    await sc.completing.get(id)?.catch(() => {})
    const task = await sc.store.get(id)
    // 进了回收站的对话当不存在：别的对话（message_peer）或后台结果不能再把它拉起来跑一轮
    if (!task || taskDeleted(task)) throw new Error('任务不存在')
    const got = sc.reserve(task)
    // 已经有了执行位：并发进来的两条消息只能有一条启动，另一条交给路由按 409 处理
    if (!got.fresh) {
      taskLog(id, '新开一轮被拒：执行位已被占', { messageId: msg?.messageId })
      throw new TaskBusyError('任务正在执行，请等它完成或先停止')
    }
    const entry = got.value
    const next = entry.task
    const undo = keepTurn(next, ['resolved', 'child', 'todos'])
    let m = msg
    let rec: TaskMessage | undefined
    const q = m ? undefined : takeHeld(id)
    if (!m) {
      if (!q) {
        sc.release(entry)
        return next
      }
      taskLog(id, '接着处理排着的消息', { messageId: q.id })
      m = { text: q.text, attachments: q.attachments, recorded: true }
      // 这一轮已经结束、马上按新的一轮交给 CLI：把消息上的交付状态从将来的「结束后自动处理」改成实际发生的事
      // 合进来的几封信一起改（见 holdForNextTurn）
      markHeld(next.messages, [q], 'next')
      // 排着的消息只记了正文：面板替别人说的（后台结果、子对话上报、面板说明）要按对话里记下的那条认出来，
      // 不然会被当成用户的新要求，计划提醒追着它要改计划
      rec = next.messages.find((x) => x.id === q.id)
      if (rec && (rec.role !== 'user' || rec.panel || rec.child)) m = { ...m, panel: rec.panel ?? 'note' }
    }
    sc.notePlanInput(next, !!m.panel || !!m.child)
    // 用户发话了：计划停在「先问用户」的解除。排着的按他当时说话的时间算，在停下以前说的不算；
    // 排着的在对话里找不到的是面板补给 Agent 的说明（例如独立分支开好了），不是他说的
    const spoke = !m.panel && !m.child && !m.peer && !rec?.peer && !m.review && !(m.recorded && !rec)
    const rehold = spoke ? releaseAskFirst(next, { since: rec?.at }) : undefined
    // 用户发了新消息：上一轮已经全部做完的 CLI 待办收起，不再一直挂着「待办已完成」
    if (!m.panel && !m.child && !m.peer) next.todos = settledTodos(next.todos)
    if (freshChance(m)) sc.resetNudge(next.id)
    // 这条消息新记进对话时一并记下交付方式和独立分支的改动情况：界面读它就能说清「已排到下一轮」「N 个文件未提交」。
    // 页面上发的消息（带 messageId）排到这里就是马上交给 CLI（start 在后面），先记成 wait，
    // 界面从「待认领」改成「已交给 CLI」；没交出去时再改成 lost（见下面的 catch）。
    // 面板推给对话的消息（panel / child / peer、内部补发的）不画在用户气泡上，不记交付方式
    const how = m.delivery ?? (m.messageId ? 'wait' : undefined)
    let expanded = ''
    const newMessage = (sent = how): TaskMessage => ({
      id: m.messageId ?? randomUUID(),
      role: m.panel ? ('system' as const) : ('user' as const),
      agentId: '',
      step: '',
      text: m.text,
      ...(m.panel ? { panel: m.panel } : {}),
      ...(m.child ? { child: m.child } : {}),
      ...(m.peer ? { peer: m.peer } : {}),
      ...(m.summaryCards?.length ? { summaryCards: m.summaryCards } : {}),
      ...(expanded ? { prompt: expanded } : {}),
      tools: [],
      ...(m.attachments.length ? { attachments: m.attachments } : {}),
      ...(sent ? { delivery: { how: sent, at: new Date().toISOString() } } : {}),
      ...(m.worktree ? { worktree: m.worktree } : {}),
      at: new Date().toISOString(),
    })
    let message: TaskMessage | undefined
    // 占到执行位以后哪一步出错都要走到下面的 catch：漏在外面的话执行位一直占着，对话显示正在执行、再发什么都被拒
    try {
      // 父对话、其他对话发来的：交给 CLI 的那份前面写明来源（见 sourceHeader），对话里记的原文不变
      const head = m.panel ? '' : sourceHeader({ peer: m.peer })
      const raw = await expandForWorkflow(next, m.text)
      expanded = head ? head + (raw || m.text) : raw
      dropEndNotes(next)
      // 已完成的子对话又被继续：重新算进行中，这次的改动要再合一次才算完成
      if (next.parentTaskId && next.resolved) {
        reopenChild(next)
        // 一律用 --resume 接回原会话，不管上下文多大（用户 2026-10-31 定的，取代 ADR 0007 的「上下文大就开新会话带摘要」）
        // 又要接着做：再完成一次时该重新上报父对话
        sc.reportedDone.delete(id)
        sc.mergeNudged.delete(id)
      }
      // 请过收尾又开始干活：收尾请求作废，做完要重新请求
      dropWrapRequest(sc, next, m.panel ? 'panel' : 'asked')
      // 独立分支的工作区被回收后又被继续：先建回来，附件落盘和这一轮执行才有目录
      const project = next.projectId ? await sc.deps.projects.get(next.projectId) : null
      const restoreErr = project ? await sc.restoreWorktree(next, project) : ''
      if (restoreErr) {
        taskLog(id, '独立分支没建起来，消息没交出去', { messageId: m.messageId, error: restoreErr })
        // 独立分支没建起来，这一轮没跑：这条消息没能交给 CLI，不能标成「已交给 CLI」
        if (!m.recorded) next.messages.push(newMessage('lost'))
        rehold?.()
        sc.recordWorktreeError(next, restoreErr)
        await sc.store.update(id, next)
        sc.release(entry)
        return next
      }
      // 附件拷进这个对话的对话目录，交给 Agent 的是这一份（对话里显示、导出仍用原来的那份）
      const placed = m.placed ?? (await sc.placeInTask(next, m.attachments))
      if (!m.recorded) next.messages.push((message = newMessage()))
      taskLog(id, '新开一轮', {
        messageId: m.messageId,
        recorded: m.recorded || undefined,
        panel: m.panel,
        delivery: how,
      })
      const text = withAttachments(m.prompt || expanded || m.text, placed)
      return await start(entry, text, false, await sc.deps.agents.list())
    } catch (e) {
      taskLog(id, '新开一轮启动失败', { messageId: m.messageId, error: e as Error })
      // 没交给 CLI：用户发的留在对话里标「没送出去」，排着的那条也别再写着「接着处理」（执行中的状态 start 自己还原）。
      // 面板替别人说的不留半截：调用方会报错或者重试，留着的话重试一次就多一条
      rehold?.()
      const keep = m.messageId && !m.recorded ? (message ?? newMessage()) : undefined
      if (keep) keep.delivery = { how: 'lost', at: new Date().toISOString() }
      undo([message?.id ?? '', keep?.id ?? ''])
      if (keep) next.messages.push(keep)
      if (q) markHeld(next.messages, [q], 'lost')
      if (keep || q) await sc.store.update(id, next).catch(() => {})
      sc.release(entry)
      throw e
    }
  }

  /**
   * 一条消息交给正在跑的任务，先试能实时送到 CLI 的办法：
   * CLI 正停在等下一句 → 直接交回同一个进程；支持插话 → 插话；
   * 能用面板工具取补充 → 登记给它取；都收不下就记下来，这一轮结束后马上开始新一轮。
   * 返回的 how 是这条消息实际去了哪里：调用方把它落到那条消息上，界面才知道该说「插进当前轮」还是「排到下一轮」
   */
  async function deliver(
    entry: Live,
    msg: TaskMessage,
    text: string,
    attachments: Attachment[],
    placed: Attachment[] = attachments,
  ): Promise<{ task: Task; how: DeliveryHow }> {
    const task = entry.task
    entry.prewarmFrom = undefined
    const pushed = msg.role !== 'user' || !!msg.panel || !!msg.child
    sc.notePlanInput(task, pushed, msg.at)
    // 已标完成的子对话 CLI 还停在等下一句时（例如完成和这条消息撞在一起，进程还没收掉），消息直接交给它接着做：
    // 不清掉完成标记的话它明明在跑，界面和父对话看到的还是「已完成」，做完也不会再上报（reportedDone 挡着）
    if (task.parentTaskId && task.resolved && !msg.panel) {
      reopenChild(task)
      sc.reportedDone.delete(task.id)
      sc.reportedState.delete(task.id)
      sc.mergeNudged.delete(task.id)
      entry.rev++
    }
    // 请过收尾又收到新要求（父对话交回、用户追加）：交给还停着的 CLI、插进这一轮也一样作废收尾请求，
    // 不然父对话一直被「子对话已经请你收尾」叫醒（用户 2026-12-08 报）。面板自己的提示不算新要求
    if (!msg.panel && dropWrapRequest(sc, task)) entry.rev++
    // CLI 收到上一条后一直没有任何输出（卡住了）：再往这一轮里插话也不会有回应，停掉它、接回会话重开
    const stuck = stalledTurn(task.id)
    if (stuck) {
      taskLog(task.id, '交付：CLI 卡住，重开', { messageId: msg.id })
      return restartStalled(entry, msg, text, placed, stuck.input)
    }
    // 交给 CLI 的是拷进任务目录的那一份（placed）；记进对话的 msg 仍是用户原来的附件，缩略图从附件目录读
    // 等着的时候角色、全局说明改过，或者这句话点名了它没带的技能：核对出来按 stale 重开。核对期间进程可能刚好退出、
    // 执行位已经释放，也当成 stale：再往这个执行位里插话没人处理
    const checked = recheckWait(task, msg)
    if (checked) await checked
    const wait = checked && sc.live.get(task.id) !== entry ? 'stale' : deliverWait(task, msg, placed)
    taskLog(task.id, '交付：等下一句', {
      messageId: msg.id,
      role: msg.role === 'user' && !msg.panel ? undefined : msg.panel || msg.role,
      wait,
      awaitingUser: task.awaitingUser,
      working: task.working,
    })
    if (wait === 'ok') {
      // CLI 停在等下一句（上一轮已结束）：用户的新消息同样收起全部做完的待办
      if (msg.role === 'user' && !msg.panel && !msg.child && !msg.peer) task.todos = settledTodos(task.todos)
      if (msg.role === 'user' && freshChance(msg)) sc.resetNudge(task.id)
      task.updatedAt = new Date().toISOString()
      markDelivery(task, msg, 'wait')
      await sc.store.update(task.id, task)
      return { task, how: 'wait' as const }
    }
    // 等着的还是旧 CLI：让它退出，按输入框里现在的选择重新开始这一轮
    if (wait === 'stale') {
      taskLog(task.id, '交付：等着的是旧 CLI，按现在的选择重开', { messageId: msg.id })
      entry.restart = true
      if (entry.done) await entry.done
      const next = sc.live.get(task.id)
      if (next) {
        if (deliverWait(next.task, msg, placed) === 'ok') {
          next.task.updatedAt = new Date().toISOString()
          markDelivery(next.task, msg, 'wait')
          await sc.store.update(task.id, next.task)
          return { task: next.task, how: 'wait' as const }
        }
        return intoTurn(next, msg, text, placed)
      }
      // 这次要记进对话的是用户原来的附件（上传目录的绝对路径），拷进任务目录的那份只给 CLI。
      // panel / child / peer / worktree 也要带过去：不带的话面板推给父对话的那条（例如「子对话停止 + 未提交改动」）
      // 会变成一条普通用户消息，行上的「N 个文件未提交」和「继续」都没了
      return {
        task: await followUp(task.id, {
          text,
          attachments: msg.attachments ?? [],
          placed,
          // 沿用页面本地那条待认领消息的 id：推送到达时按 id 换成这一份
          messageId: msg.id,
          delivery: 'next',
          ...(msg.panel ? { panel: msg.panel } : {}),
          ...(msg.child ? { child: msg.child } : {}),
          ...(msg.peer ? { peer: msg.peer } : {}),
          ...(msg.worktree ? { worktree: msg.worktree } : {}),
        }),
        how: 'next' as const,
      }
    }
    return intoTurn(entry, msg, text, placed)
  }

  /**
   * 重启卡住的 CLI：停掉这一轮（原因记成 stalled，不说成用户暂停），接回原会话开新的一轮，
   * 把没得到回应的那条和新消息一起交过去；对话里只显示新消息本身
   */
  async function restartStalled(entry: Live, msg: TaskMessage, text: string, placed: Attachment[], missed: string) {
    const id = entry.task.id
    log.warn('task', 'CLI 没有响应，停掉它接回会话重开', { task: id })
    // 「没有响应」那一行记下结果：停下的说明是临时的，开新一轮时会被去掉
    for (const m of entry.task.messages)
      if (m.alert?.kind === 'no_response' && !m.alert.resolved)
        m.alert = { ...m.alert, resolved: t('收到新消息时停掉了卡住的 Agent，接回会话重新开始') }
    sc.stopTask(id, 'stalled')
    if (entry.done) await entry.done
    // 停下的这段时间里别的消息已经开了新的一轮：交给那一轮
    const next = sc.live.get(id)
    if (next) return deliver(next, msg, text, [], placed)
    const prompt =
      `（面板说明：上一条交给你的消息你一直没有回应，CLI 卡住了，面板已经停掉它并接回这个会话。没被处理的那条是：\n${missed}\n\n` +
      `先处理它，再处理下面这条新消息。）\n\n${text}`
    const task = await followUp(id, {
      text: msg.text,
      attachments: msg.attachments ?? [],
      placed,
      // 沿用页面本地那条待认领消息的 id（和其余交付路径一样）
      messageId: msg.id,
      ...(msg.panel ? { panel: msg.panel } : {}),
      ...(msg.child ? { child: msg.child } : {}),
      ...(msg.peer ? { peer: msg.peer } : {}),
      prompt,
      delivery: 'restart',
    })
    return { task, how: 'restart' as const }
  }

  /**
   * 把交付结果记到那条消息上（界面按它说清消息去了哪里）。按 id 找：插话那条记在节点的消息上，
   * 是异步之前就 push 进去的一份拷贝，改手里这个 msg 不会反映到对话里
   */
  function markDelivery(task: Task, msg: TaskMessage, how: DeliveryHow) {
    const at = new Date().toISOString()
    for (const m of task.messages)
      if (m.id === msg.id && m.role === 'user') {
        m.delivery = { how, at }
        return
      }
  }

  /** CLI 没在等下一句：插话 → 登记给 read_user_notes → 记下来这一轮结束后接着处理 */
  async function intoTurn(entry: Live, msg: TaskMessage, text: string, attachments: Attachment[]) {
    const task = entry.task
    const how = await steerTask(task, withAttachments(text, attachments), msg)
    if (!how) {
      task.messages.push(msg)
      holdForNextTurn(task.id, msg)
    }
    taskLog(task.id, '交付：插进这一轮', { messageId: msg.id, how: how || 'held' })
    markDelivery(task, msg, how || 'held')
    task.updatedAt = new Date().toISOString()
    await sc.store.update(task.id, task)
    return { task, how: how || ('held' as const) }
  }

  return { deliver, expandForWorkflow, followUp, spawnChildOf, start }
}
