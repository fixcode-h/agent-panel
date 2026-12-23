import { setChild } from '../../shared/children/task-child.ts'
import { Task, type TaskTestRun, type TestStep } from '../../shared/schema.ts'
import { createParentTests, parentTestFailText, parentTestRun } from '../parent-tests.ts'
import {
  currentTestSteps,
  matchTestStep,
  mergeTestRun,
  parentRunSteps,
  pickSteps,
  testRunLines,
} from '../../shared/test-steps.ts'
import { jobMs, type BgJob } from '../background.ts'
import { stepRun } from '../step-run.ts'
import { log } from '../log.ts'
import { markWrapUp } from '../../shared/plan/index.ts'
import type { TasksScope } from './scope.ts'
import { currentTask, readTask } from './read.ts'
import {
  PARENT_TEST_NONE_LETTER,
  parentTestFailedLetter,
  parentTestPassedLetter,
} from '../../shared/prompt/letters/build.ts'

/**
 * 测试步骤：父对话代跑子对话的测试（ADR 0018 / 0020）、记录测试结果、重启后接着等还没出结果的测试。
 */
export function createTestRuns(sc: TasksScope) {
  /**
   * 父对话测试（ADR 0018 / 0020）：子对话合回后，面板在父对话目录里按顺序跑范围为 parent 的步骤（全量单测、全量界面检查、e2e）。
   * 一次只跑一批的一步：多个子对话同时合并时重测试（WSL e2e 这类）排成一条队，不并着抢机器；
   * 后台命令本身还走父对话目录的独占队列，和 UE 编译这类同样吃资源的命令共用一条队。
   * 成功才让子对话收尾（标完成、删分支），失败把报错和来源交回它修。
   */
  const parentTests = createParentTests({
    start: async ({ run, step, name }) => {
      const child = await currentTask(sc, run.childId)
      const parent = await currentTask(sc, run.parentId)
      if (!child || !parent) return { ok: false, info: '这个子对话或父对话已经不在了，这批测试没有跑。' }
      const project = child.projectId ? await sc.deps.projects.get(child.projectId) : null
      const r = sc.background.start({
        taskId: parent.id,
        name,
        // 按步骤自己的环境直接起进程，不再包一层字符串交给设置里的 shell（server/step-run.ts）
        ...(await stepRun(step, child.platform || process.platform, project?.wslDistro ?? '')),
        cwd: step.cwd,
        root: await sc.taskDir(parent),
        // 和编译共用一条独占队：同一目录同一时间只跑一条，UE 编译跑着时新测试排在后面
        exclusive: true,
        // 被停掉（测试卡住时用户用 stop_background 停）也要把结果交回来：队列靠它推进，
        // 不然这一批既不算通过也不算失败，等它的子对话永远停在「等父对话测试」
        notifyOnStop: true,
        ...(step.timeoutSec ? { timeoutMinutes: Math.max(1, Math.ceil(step.timeoutSec / 60)) } : {}),
      })
      if (!r.ok) return { ok: false, info: r.info }
      return { ok: true, id: r.id! }
    },
    record: async (run, step, done) => {
      await recordTestRun(run.childId, parentTestRun(step, done, new Date().toISOString()))
    },
    pass: async (run) => {
      const tk = await currentTask(sc, run.childId)
      if (!tk) return
      const parent = await currentTask(sc, run.parentId)
      const lines = testRunLines(tk.testRuns)
      await sc.childMerged(
        run.childId,
        parentTestPassedLetter(lines),
        parent ? { peer: await sc.peerOf(parent, 'parent', 'test', `父对话测试通过：${run.childTitle}`) } : {},
      )
    },
    fail: async (run, failed) => {
      const tk = await currentTask(sc, run.childId)
      if (!tk?.child?.wrapRequest) return
      const failedText = parentTestFailText(failed)
      // 报错原文只留前面一段：它会随任务存盘，父对话读到的也只有第一行
      const info = failedText.length > 4000 ? `${failedText.slice(0, 4000)}…` : failedText
      // 用单独的状态：'failed' 的语义是「没合进去」，这里分支已经合回、只是测试没过，两侧的说明完全不同（评审 R3）
      setChild(tk, { wrapRequest: { ...tk.child?.wrapRequest, state: 'test-failed', info } })
      markWrapUp(tk, 'merge', 'running', `父对话测试没通过：第 ${failed.index + 1} 步「${failed.step.name}」`)
      tk.updatedAt = new Date().toISOString()
      const entry = sc.live.get(tk.id)
      if (entry) entry.rev++
      await sc.store.update(tk.id, tk)
      // 失败要重新上报一次：状态从「待收尾」变成「未完成」，父对话计划里等它那步要跟着改说法
      sc.reportedState.delete(tk.id)
      const lines = testRunLines(tk.testRuns)
      await sc.sendToChild(
        run.parentId,
        run.childId,
        parentTestFailedLetter({ id: run.childId, title: run.childTitle }, failedText, lines),
        'build',
        'test',
        true,
      )
    },
    // 起命令期间这一批被取消（丢弃独立分支）：把刚起来的那条命令停掉
    stop: (run, jobId) => {
      sc.background.stopOne(run.parentId, jobId)
    },
    onError: (where, error) => {
      log.warn('task', '父对话测试推进失败', { where, error: error.message })
    },
  })

  /** 记一步测试的耗时：同一条步骤 + 同一个执行方只留最后一次，tries 累加（见 mergeTestRun） */
  async function recordTestRun(taskId: string, run: Omit<TaskTestRun, 'tries'>) {
    const entry = sc.live.get(taskId)
    const tk = entry?.task ?? (await sc.store.get(taskId))
    if (!tk) return
    tk.testRuns = mergeTestRun(tk.testRuns, run)
    tk.updatedAt = new Date().toISOString()
    if (entry) entry.rev++
    await sc.store.update(tk.id, tk)
  }

  /**
   * 子对话自己跑的项目测试步骤也记耗时：收尾总结里它和父对话跑的那几行能放在同一张表里对齐。
   * 只认能对应到项目测试步骤的后台命令（matchTestStep），Agent 自己拼的查看命令不记；
   * 耗时用后台命令的真实起止时间，不靠 Agent 自报
   */
  async function recordSelfTestRun(job: BgJob) {
    const tk = await currentTask(sc, job.taskId)
    if (!tk) return
    const project = tk.projectId ? await sc.deps.projects.get(tk.projectId) : null
    const step = matchTestStep(
      await testStepsOf(tk),
      job.command,
      tk.platform || process.platform,
      project?.wslDistro ?? '',
    )
    if (!step) return
    await recordTestRun(tk.id, {
      stepId: step.id,
      stepName: step.name,
      by: 'self',
      ok: job.state === 'done',
      durationMs: jobMs(job),
      at: new Date().toISOString(),
    })
  }

  /**
   * 合回成功、要由父对话跑测试时：把子对话记成「等父对话测试」，再把这一批排进队列。
   * 不调用 childMerged：那一步会把计划里的收尾标完成、清掉 wrapRequest、收口删分支——
   * 父对话测试没通过之前，这些都不能做
   */
  async function startParentTests(child: Task, steps: TestStep[]) {
    // 调用方取出它以后合过分支、读过项目，那一轮可能已经被放弃、换了一份：按 id 记在现在的那份上
    const saving = sc.store.edit(child.id, (tk) => {
      if (!tk.parentTaskId || !tk.child?.wrapRequest) return null
      setChild(tk, { wrapRequest: { ...tk.child.wrapRequest, state: 'testing', info: '' } })
      markWrapUp(tk, 'merge', 'waiting', `已合回，等父对话跑测试：${steps.map((s) => s.name).join('、')}`)
      return { child: tk.child, plans: tk.plans }
    })
    const entry = sc.live.get(child.id)
    if (entry) entry.rev++
    const tk = await saving
    if (tk) parentTests.enqueue({ parentId: tk.parentTaskId, childId: tk.id, childTitle: tk.title, steps })
  }

  /**
   * 这个子对话要由父对话跑的步骤：以项目当前设置为准（调用前现读），任务快照只在项目被删、
   * 读不到时兜底——和 parentRunRole 的判断、提示词里的步骤是同一份来源，不然提示词说「父对话会跑」、
   * 执行时却一条都跑不了。
   */
  async function testStepsOf(tk: Task) {
    // 读项目失败（文件被占 / 写坏 / 权限）不能默默当成「项目不存在」：那会退回旧快照、把用户刚改的设置
    // 当成没生效，现象和这个 bug 一模一样还没痕迹。先留一条 warning 再兜底，子对话合并不因此失败
    const project = tk.projectId
      ? await sc.deps.projects.get(tk.projectId).catch((e) => {
          log.warn('task', '读项目失败，按任务快照判断测试步骤', {
            task: tk.id,
            project: tk.projectId,
            error: (e as Error).message,
          })
          return null
        })
      : null
    return currentTestSteps(tk.testSteps, project)
  }

  /** 这个子对话要由父对话跑的步骤（见 parentStepsOf 的说明） */
  const parentStepsOf = async (tk: Task) => parentRunSteps(await testStepsOf(tk))

  /**
   * 父对话合并后真正要排进队列的步骤：在 parentRunSteps 的基础上按子对话的实际改动筛（stepApplies）。
   * 一条都没命中就是这批改动不涉及这些步骤，不跑；子对话的改动清单取不到（空）时 pickSteps 会返回全部，
   * 那是「不知道改了什么」，保守地跑
   */
  const parentTestStepsOf = async (tk: Task) =>
    pickSteps(
      await parentStepsOf(tk),
      tk.changes.map((c) => c.path),
    ).run

  /** 这个子对话是否在等父对话测试：任务上的状态（重启后还在）+ 内存里的队列 */
  const parentTesting = (childId: string, tk: Pick<Task, 'child'>) =>
    tk.child?.wrapRequest?.state === 'testing' || parentTests.statusOf(childId) !== ''

  /**
   * 面板重启后把没跑完的父对话测试重新排队（ADR 0018）：批次记在任务上（wrapRequest.state = testing），
   * 内存里的队列随进程没了。从第一步重跑一遍——比丢掉安全，测试本身可以重复跑
   */
  async function recoverParentTests() {
    for (const raw of await sc.store.list()) {
      if (raw.archived || raw.child?.wrapRequest?.state !== 'testing') continue
      const tk = await readTask(sc, raw.id)
      if (!tk) continue
      if (!tk.parentTaskId) {
        setChild(tk, { wrapRequest: undefined })
        await sc.store.update(tk.id, tk)
        continue
      }
      const steps = await parentTestStepsOf(tk)
      if (!steps.length) {
        await sc
          .childMerged(tk.id, PARENT_TEST_NONE_LETTER)
          .catch((e) => log.warn('task', '没有父对话测试步骤时收尾失败', { task: tk.id, error: (e as Error).message }))
        continue
      }
      await startParentTests(tk, steps)
      log.info('task', '重启后重新排队父对话测试', {
        task: tk.id,
        parent: tk.parentTaskId,
        steps: steps.map((s) => s.name),
      })
    }
  }

  return {
    parentTestStepsOf,
    parentTesting,
    parentTests,
    startParentTests,
    recordSelfTestRun,
    recoverParentTests,
  }
}
