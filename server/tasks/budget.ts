import { randomUUID } from 'node:crypto'
import { budgetFor, budgetLevel, budgetNote, budgetUse, unpricedNote, type BudgetLevel } from '../../shared/budget.ts'
import { addSample, rateNote, rateSpike, treeRunMs, type RateSample } from '../../shared/budget-rate.ts'
import type { Task } from '../../shared/schema.ts'
import { wakeHold, type WakeHold } from '../../shared/wake.ts'
import { log } from '../log.ts'
import type { TasksScope } from './scope.ts'
import { freshTask, readTask } from './read.ts'

/**
 * 父对话的用量上限（见 shared/budget.ts）：每一轮结束时按整棵对话树核一次，顺带记速率样本（见 checkRate）。
 * 过了提醒线在顶层对话里说一次；到了上限停下树上所有还在跑的对话（StopReason 'budget'），也只说一次。
 * 到上限后用户再发消息照样跑一轮（那是用户自己要的），跑完这里又会停下；调高上限后提醒级别跟着回落。
 */
export function createBudget(s: TasksScope) {
  /** 顶层对话：顺着 parentTaskId 往上找，断了（父对话被删）就停在最后一个能找到的 */
  async function rootOf(tk: Task): Promise<Task> {
    let cur = tk
    const seen = new Set<string>([cur.id])
    while (cur.parentTaskId && !seen.has(cur.parentTaskId)) {
      const up = await readTask(s, cur.parentTaskId)
      if (!up) break
      seen.add(up.id)
      cur = up
    }
    return cur
  }

  /** 按整棵树现算一次用量和级别（只读）；顶层对话没有项目时为空 */
  async function measure(tk: Task) {
    const root = await rootOf(tk)
    if (!root.projectId) return undefined
    // 新建时单独设了上限的对话用它自己的，没设用项目的（A6 ①）
    const { budget, own } = budgetFor(root, await s.deps.projects.get(root.projectId))
    // 列表里的用量最多落后一次落盘：在跑的对话用内存里那一份
    const all = (await s.store.list()).map((x) => freshTask(s, x))
    const use = budgetUse(root.id, all)
    return { root, budget, own, all, use, level: budgetLevel(use, budget) }
  }

  /**
   * tk 所在的对话树是不是已经用到上限：只判断、不停任何东西，叫醒对话之前用（见 holdWake）。
   * 父对话超限时如果是空闲的，checkBudget 不会把它记成 budget，只看它的 stopReason 挡不住，要现算。
   * 核不出来按没超限算，和 checkBudget 一样不挡对话
   */
  async function overBudget(tk: Task): Promise<boolean> {
    try {
      return (await measure(tk))?.level === 'over'
    } catch (e) {
      log.warn('task', '核对用量上限失败', { task: tk.id, error: (e as Error).message })
      return false
    }
  }

  /** 现在算不算停着、为什么停：在执行位上看停止标记，不在的（只是预热着的也算不在）看落盘的 */
  const stopOf = (tk: Task) => {
    const e = s.live.get(tk.id)
    const stopping = e?.stop ? e.stopReason : undefined
    if (e && !e.prewarmFrom) return stopping
    return (e?.prewarmFrom ?? tk.status) === 'stopped' ? tk.stopReason : stopping
  }

  /**
   * 随父对话停下的（parent）：父对话还停着，就按父对话停下的原因算——用户停的是整棵树，名下的不该被测试结果、
   * 等的对话又叫起来；父对话已经接着跑了、是收尾停下的，就不挡
   */
  async function followedStop(tk: Task): Promise<Task['stopReason']> {
    const seen = new Set<string>()
    for (let cur: Task | null = tk; cur && !seen.has(cur.id);) {
      seen.add(cur.id)
      const why = stopOf(cur)
      if (why !== 'parent' || !cur.parentTaskId) return why
      cur = await readTask(s, cur.parentTaskId)
    }
    return undefined
  }

  /**
   * 面板要替别人叫醒 target（开新的一轮）之前过这一道（规则在 shared/wake.ts 的 wakeHold）：返回不叫的原因。
   * from：发这条消息的子对话 id（它自己正在被停下时这条不叫）；fromAbove：父对话 / 面板交给子对话的
   */
  async function holdWake(
    target: Task,
    opts: { from?: string; fromAbove?: boolean } = {},
  ): Promise<WakeHold | undefined> {
    const entry = s.live.get(target.id)
    const kid = opts.from ? s.live.get(opts.from) : undefined
    const cur = entry?.task ?? target
    // 只是预热着的不算在执行：按预热前的状态判（用户停下的对话点开看一眼，CLI 就先启动好了）
    const live = entry?.prewarmFrom ? undefined : entry
    const why = opts.fromAbove ? undefined : await followedStop(cur)
    return wakeHold({
      status: why ? 'stopped' : cur.status,
      stopReason: why ?? cur.stopReason,
      live: live && { stop: live.stop, stopReason: why ?? live.stopReason },
      sender: kid && { stop: kid.stop, stopReason: kid.stopReason },
      // 正在这一轮里、没在停：超没超限都交进这一轮（见 wakeHold），不用把整棵树的用量再算一遍
      overBudget: live && !live.stop ? false : await overBudget(cur),
      fromAbove: opts.fromAbove,
    })
  }

  /**
   * 一轮结束后核一次；返回 true 表示到了上限、已经停下（调用方别再推它接着做）。
   * 出错只记日志、按没到上限算：核不出来不该挡住对话
   */
  async function checkBudget(tk: Task): Promise<boolean> {
    try {
      const m = await measure(tk)
      if (!m) return false
      const { root, budget, own, all, use, level } = m
      if (level === 'over') {
        for (const x of all) if (s.live.has(x.id) && inTree(x, root.id, all)) s.stopTask(x.id, 'budget')
      }
      await notice(
        root.id,
        level,
        (level === 'warn' || level === 'over') && budget ? budgetNote(level, use, budget, own) : '',
      )
      // 设了费用上限、跑的模型却没填单价：上限到不了，说清楚，别让用户以为设了就管用
      const unpriced = [...new Set(all.filter((x) => inTree(x, root.id, all)).flatMap((x) => x.usage.unpriced ?? []))]
      if (budget && budget.costUsd > 0 && unpriced.length && !root.budget?.unpricedAt)
        await write(root.id, (tk, at) => {
          if (tk.budget?.unpricedAt) return false
          tk.budget = { ...tk.budget, unpricedAt: at }
          return unpricedNote(unpriced, budget)
        })
      if (level !== 'over') await checkRate(root, use.tokens, all)
      return level === 'over'
    } catch (e) {
      log.warn('task', '核对用量上限失败', { task: tk.id, error: (e as Error).message })
      return false
    }
  }

  /** 每个顶层对话最近的用量样本（速率提醒用，只在内存里：重启后重新攒） */
  const samples = new Map<string, RateSample[]>()

  /**
   * 速率提醒（shared/budget-rate.ts）：每一轮结束记一个整棵树的样本，最近 10 分钟比平均快很多时在顶层对话里说一次。
   * 只提醒、不停；提醒过的对话（rateNoticeAt）不再记样本。不动 budget.notice：通知渠道按它的 warn / over 发
   */
  async function checkRate(root: Task, tokens: number, all: Task[]) {
    if (root.rateNoticeAt) return
    const now = Date.now()
    const list = addSample(samples.get(root.id) ?? [], { at: now, tokens, runMs: treeRunMs(root.id, all, now) })
    samples.set(root.id, list)
    const spike = rateSpike(list)
    if (!spike) return
    samples.delete(root.id)
    await write(root.id, (tk, at) => {
      if (tk.rateNoticeAt) return false
      tk.rateNoticeAt = at
      log.info('task', '用量速率提醒', { task: root.id, tokens: spike.tokens, factor: Math.floor(spike.factor) })
      return rateNote(spike)
    })
  }

  /** 记下提醒到了哪一级：升级时在顶层对话里写一条，回落（调高了上限）时只清标记 */
  async function notice(rootId: string, level: BudgetLevel, text: string) {
    const want = level === 'warn' || level === 'over' ? level : undefined
    const rank = (x?: string) => (x === 'over' ? 2 : x === 'warn' ? 1 : 0)
    await write(rootId, (tk) => {
      if (tk.budget?.notice === want) return false
      const up = rank(want) > rank(tk.budget?.notice)
      tk.budget = { ...tk.budget, notice: want }
      return up ? text : ''
    })
  }

  /**
   * 改顶层对话上的记号，附带写一条系统消息：在跑的改内存里那一份，没在跑的读盘改。
   * change 返回要写的话（空的只存记号），返回 false 表示没有要改的
   */
  async function write(rootId: string, change: (tk: Task, at: string) => string | false) {
    const entry = s.live.get(rootId)
    const tk = entry?.task ?? (await s.store.get(rootId))
    if (!tk) return
    const at = new Date().toISOString()
    const text = change(tk, at)
    if (text === false) return
    if (text) {
      tk.messages.push({ id: randomUUID(), role: 'system', agentId: '', step: '', text, tools: [], at })
      tk.updatedAt = at
    }
    if (entry) entry.rev++
    await s.store.update(rootId, tk)
  }

  return { checkBudget, holdWake, overBudget }
}

/** x 是不是 rootId 这棵对话树上的（含它自己） */
function inTree(x: Task, rootId: string, all: Task[]): boolean {
  const byId = new Map(all.map((t) => [t.id, t]))
  const seen = new Set<string>()
  for (let cur: Task | undefined = x; cur && !seen.has(cur.id); cur = byId.get(cur.parentTaskId ?? '')) {
    if (cur.id === rootId) return true
    seen.add(cur.id)
  }
  return false
}
