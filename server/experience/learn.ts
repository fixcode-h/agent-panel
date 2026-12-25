import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import {
  EXPERIENCE_KINDS,
  type ExperienceInput,
  EXP_PATHS_MAX,
  ExperienceSettings,
  type LearnResult,
  type LearnedEntry,
  type LearnedNote,
  MAX_EXPERIENCES,
  ProjectExperience,
  experienceProblems,
  globBase,
  newExperienceId,
  rankExperience,
} from '../../shared/experience.ts'
import { digestOf, digestText, gateReason, landingCovered, type TraceTool } from '../../shared/experience-gate.ts'
import { branchNameOf } from '../../shared/doc-root.ts'
import { t } from '../../shared/i18n.ts'
import type { Agent, Project, Task } from '../../shared/schema.ts'
import { experienceRun, learnPrompt, parseLearned, type LearnedItem } from './ai.ts'
import { askOneshot } from '../oneshot/index.ts'
import { loadProjectExperience, mergeLearned, mutateProjectExperience } from '../projects/experience.ts'
import { detectVcs } from '../vcs/detect.ts'
import { projectDocRoot } from '../docs/root.ts'
import { getSettings } from '../settings.ts'
import { DATA_DIR, readJson, writeJsonAtomic } from '../store.ts'
import { log } from '../log.ts'

/**
 * 整个对话完成后学经验（设计稿 §6）：
 * 1. 顶层对话一轮结束就排一次，空闲够久（设置里的分钟数）再看——这期间用户追问了、对话又跑起来了就重排；
 * 2. 到点时这个对话不能还在跑（一轮结束就学，ADR 0066；以前要整个对话树完成），否则不学；
 * 3. 只看上次学过之后的新工具调用，先机械摘要和过闸门（不花 token），过了才调一次模型提炼；
 * 4. 学到的条目按规矩校验、路径必须存在，合进已有的同一件事或新加，结果在对话里写一行。
 * 学过的时间记在数据目录 experience-state.json：同一段对话不会反复学。
 */

type Lister<T> = { list(): Promise<T[]>; get(id: string): Promise<T | null> }

export interface LearnDeps {
  /** 整份任务（含消息） */
  getTask(id: string): Promise<Task | null>
  /** 任务列表（只用 id 和 parentTaskId 找子对话） */
  listTasks(): Promise<Pick<Task, 'id' | 'parentTaskId'>[]>
  /** 这个对话的这一轮是不是结束了（不在跑） */
  isDone(task: Task): Promise<boolean>
  projects: Lister<Project>
  agents: Lister<Agent>
  /**
   * 在对话里写一条：学到了什么（learned：画成按条展示的卡片），或者提炼失败的原因（error：可点开的警告行）。
   * text 照旧写一句话：导出、对话摘要和不认识 learned 的地方读它
   */
  note(taskId: string, text: string, opts?: { error?: string; learned?: LearnedNote }): Promise<void>
}

const STATE_FILE = () => path.join(DATA_DIR, 'experience-state.json')
interface LearnState {
  /** 顶层对话 id → 学到哪个时刻为止（消息的 at） */
  learned: Record<string, string>
  /** 项目 id → 当天提炼了几次 */
  daily: Record<string, { day: string; count: number }>
  /** 项目 id → 哪天提示过「经验满了」：同一个项目一天只提示一次，不在每个对话里刷 */
  fullNotified: Record<string, string>
}

async function readState(): Promise<LearnState> {
  const raw = (await readJson(STATE_FILE()).catch(() => undefined)) as Partial<LearnState> | undefined
  return { learned: raw?.learned ?? {}, daily: raw?.daily ?? {}, fullNotified: raw?.fullNotified ?? {} }
}

let stateChain: Promise<unknown> = Promise.resolve() // 模块状态：排队，丢了没事
function updateState(fn: (s: LearnState) => void) {
  const run = stateChain.then(async () => {
    const s = await readState()
    fn(s)
    // 只留最近的 2000 个对话：删掉的对话不用一直记着
    const keys = Object.keys(s.learned)
    if (keys.length > 2000) for (const k of keys.slice(0, keys.length - 2000)) delete s.learned[k]
    await writeJsonAtomic(STATE_FILE(), s)
  })
  stateChain = run.catch(() => {})
  return run
}

const today = () => new Date().toISOString().slice(0, 10)

/** 落点目录往下两级的结构：交给模型判断「哪个目录是这类东西的家」，最多 80 行 */
async function treeOf(root: string, dirs: string[]) {
  const out: string[] = []
  for (const d of dirs) {
    const walk = async (rel: string, depth: number) => {
      if (out.length >= 80) return
      const names = await readdir(path.join(root, rel), { withFileTypes: true }).catch(() => [])
      for (const n of names.slice(0, 30)) {
        if (out.length >= 80) return
        if (n.name.startsWith('.')) continue
        const r = rel ? `${rel}/${n.name}` : n.name
        out.push(`${'  '.repeat(depth)}${n.isDirectory() ? `${n.name}/` : n.name}`)
        if (n.isDirectory() && depth < 1) await walk(r, depth + 1)
      }
    }
    out.push(`${d}/`)
    await walk(d, 1)
  }
  return out.join('\n')
}

/** 路径还在不在：命令类的不查；glob 查它的固定前缀 */
/**
 * 路径在不在：绝对路径（项目外的文档根 G:/Project/ProjectDoc/...）直接看；相对路径按项目根、文档根依次找。
 * 以前一律 path.join(项目根, 路径)，绝对路径拼出来永远不存在，文档根下的 adr/、modules/ 也被当成不存在丢掉（2026-11-26 复盘 P1-10）
 */
async function pathExists(roots: string[], p: string) {
  const base = globBase(p)
  if (!base) return false
  const abs = path.isAbsolute(base) || /^[A-Za-z]:[\\/]/.test(base)
  for (const f of abs ? [base] : roots.map((r) => path.join(r, base)))
    if (
      await stat(f).then(
        () => true,
        () => false,
      )
    )
      return true
  return false
}

/** 经验里的路径按哪些目录找：项目根，再加文档根（在项目外时） */
async function pathRoots(project: Project, agents: Agent[], vcs?: string) {
  const doc = await projectDocRoot(project.path, agents, vcs).catch(() => undefined)
  return [project.path, ...(doc?.root && doc.root !== project.path ? [doc.root] : [])]
}

/** 学到的一条按规矩整理：裁掉超长的、去掉不存在的路径；不合格返回原因 */
export async function shapeLearned(
  item: LearnedItem,
  roots: string[],
  extra: Pick<ProjectExperience, 'branch'> & { taskId: string },
): Promise<{ item?: ProjectExperience; why?: string }> {
  let paths = item.paths.slice(0, EXP_PATHS_MAX)
  if (item.kind !== 'command') {
    const ok: string[] = []
    for (const p of paths) if (await pathExists(roots, p)) ok.push(p)
    if (paths.length && !ok.length) return { why: t('路径都不存在：{paths}', { paths: paths.join('、') }) }
    paths = ok
  }
  const now = new Date().toISOString()
  const draft = {
    id: newExperienceId(),
    kind: item.kind,
    title: item.title.slice(0, 60),
    body: item.body.slice(0, 300),
    keywords: [...new Set(item.keywords.map((k) => k.slice(0, 30)))].slice(0, 8),
    paths,
    enabled: true,
    source: 'auto' as const,
    taskIds: [extra.taskId],
    branch: extra.branch,
    createdAt: now,
    updatedAt: '',
  }
  const problems = experienceProblems(draft)
  if (problems.length) return { why: problems.join('；') }
  const p = ProjectExperience.safeParse(draft)
  return p.success ? { item: p.data } : { why: p.error.issues.map((x) => x.message).join('；') }
}

/** 一轮结束后等多久再看要不要学：只够排着的下一轮开起来，用户感觉是「完成就学」 */
const SETTLE_MS = 5_000

export function createExperienceLearner(deps: LearnDeps) {
  const timers = new Map<string, NodeJS.Timeout>()
  /** 每个项目同时只跑一个提炼：几个对话同时完成时排队，不同时起好几个 CLI */
  const running = new Map<string, Promise<unknown>>()

  /**
   * 顶层对话一轮结束时调：稍等几秒就学（用户要求对话完成就学，不再等十分钟）。
   * 这几秒是给「执行中收到的消息」接着开下一轮留的：开起来了 isDone 就不成立，这次不学，等那一轮结束再来
   */
  async function schedule(taskId: string) {
    const exp = ExperienceSettings.parse((await getSettings().catch(() => null))?.experience ?? {})
    clearTimeout(timers.get(taskId))
    timers.delete(taskId)
    if (!exp.enabled || !exp.autoLearn) return
    const timer = setTimeout(() => {
      timers.delete(taskId)
      // 没学的原因（没完成、没过闸门、已覆盖……）写进日志：对话里不刷一行，但「为什么没学」要能查到
      void learn(taskId)
        .then((result) => log.info('task', '经验学习', { task: taskId, result }))
        .catch((e) => log.warn('task', '学经验失败', { task: taskId, error: (e as Error).message }))
    }, SETTLE_MS)
    timer.unref?.()
    timers.set(taskId, timer)
  }

  /** 这个对话和它所有子对话：只在顶层对话上学，子对话里的工具调用一起算 */
  async function treeOfTasks(root: Task) {
    const all = await deps.listTasks()
    const ids = [root.id]
    for (let i = 0; i < ids.length; i++) for (const x of all) if (x.parentTaskId === ids[i]) ids.push(x.id)
    const out: Task[] = [root]
    for (const id of ids.slice(1)) {
      const tk = await deps.getTask(id)
      if (tk) out.push(tk)
    }
    return out
  }

  /**
   * manual：用户在对话标题栏点了「立即学经验」。用户的指令优先（ADR 0070 的原则）：不看「自动学习」开关、
   * 不过闸门、不看「已覆盖」和每天的次数上限，只要经验功能开着、这一轮不在跑就学；
   * 上次学过之后没有新调用时整段对话重学一遍（合并按「同一件事」判重，不会重复加）
   */
  async function learn(taskId: string, opts: { manual?: boolean } = {}): Promise<LearnResult> {
    const task = await deps.getTask(taskId)
    if (!task || task.parentTaskId || !task.projectId || task.archived || task.deletedAt) return 'skip'
    const settings = await getSettings()
    const exp = ExperienceSettings.parse(settings.experience ?? {})
    if (!exp.enabled || (!exp.autoLearn && !opts.manual)) return 'off'
    if (!(await deps.isDone(task))) return 'not-done'
    const project = await deps.projects.get(task.projectId)
    if (!project?.path) return 'no-project'
    const prev = running.get(project.id) ?? Promise.resolve()
    const job = prev.catch(() => {}).then(() => learnIn(task, project, exp, settings, !!opts.manual))
    running.set(project.id, job)
    void job.finally(() => running.get(project.id) === job && running.delete(project.id)).catch(() => {})
    return job
  }

  async function learnIn(
    task: Task,
    project: Project,
    exp: ExperienceSettings,
    settings: Awaited<ReturnType<typeof getSettings>>,
    manual: boolean,
  ): Promise<LearnResult> {
    const st = await readState()
    const tasks = await treeOfTasks(task)
    const collect = (since: string) => {
      const trace: TraceTool[] = []
      let last = since
      for (const tk of tasks) {
        const roots = [project.path, tk.worktree?.path ?? ''].filter(Boolean)
        for (const m of tk.messages) {
          if (!m.at || m.at <= since) continue
          if (m.at > last) last = m.at
          for (const tool of m.tools) trace.push({ tool, roots })
        }
      }
      return { trace, last }
    }
    let { trace, last } = collect(st.learned[task.id] ?? '')
    // 手动学时上次之后没有新调用：整段对话重来一遍（用户就是想补学已经学过的这段）
    if (!trace.length && manual) ({ trace, last } = collect(''))
    if (!trace.length) return 'nothing'
    const mark = () => updateState((s) => void (s.learned[task.id] = last))
    const digest = digestOf(trace)
    // 闸门原文是给模型看的「值得学的原因」，不翻译；手动学时没过闸门也照学，原因写成用户要求的
    const reason = gateReason(digest, exp.sensitivity) || (manual ? '用户手动要求从这段对话里学经验' : '')
    if (!reason) {
      await mark()
      return 'gate'
    }
    const agents = await deps.agents.list()
    const current = await loadProjectExperience(project, agents)
    // 已有的经验已经覆盖这次的落点：不用再花一次模型调用
    if (
      !manual &&
      !digest.commands.length &&
      landingCovered(
        digest,
        current.items.filter((e) => e.enabled).flatMap((e) => e.paths),
      )
    ) {
      await mark()
      return 'covered'
    }
    const day = today()
    if (current.items.length >= MAX_EXPERIENCES) {
      await mark()
      if (st.fullNotified[project.id] === day) return 'full'
      await updateState((s) => void (s.fullNotified[project.id] = day))
      await deps.note(
        task.id,
        t('经验已经有 {n} 条，这次没再学：先到项目设置的「经验」里用 AI 评审清理一下', { n: MAX_EXPERIENCES }),
        { learned: { reason, items: [], dropped: [], full: current.items.length } },
      )
      return 'full'
    }
    const used = st.daily[project.id]?.day === day ? st.daily[project.id].count : 0
    if (!manual && exp.dailyLimit > 0 && used >= exp.dailyLimit) {
      log.info('task', '今天的经验提炼次数用完了，这次不学', { task: task.id, project: project.id })
      await mark()
      return 'limit'
    }
    await updateState((s) => void (s.daily[project.id] = { day, count: used + 1 }))
    const firstUser = task.messages.find((m) => m.role === 'user')
    const request = (firstUser?.text ?? '').slice(0, 300)
    const related = rankExperience(
      current.items,
      [request, ...digest.landing, ...digest.searches.slice(-10)].join(' '),
    ).slice(0, 8)
    const agent = agents.find((a) => a.id === task.agentId)
    const run = experienceRun(exp, settings, agent, task)
    const prompt = learnPrompt({
      request,
      digest: digestText(digest, reason),
      tree: await treeOf(project.path, digest.landing),
      related,
    })
    const res = await askOneshot({ job: 'experience', run, settings, prompt, project: project.id })
    // 失败也记下学到哪了：同一段对话不会每次空闲都再失败一次；用户在对话里能看到原因
    await mark()
    if (res.error) {
      await deps.note(task.id, t('经验提炼失败，没有重试'), { error: res.error })
      return 'error'
    }
    const parsed = parseLearned(res.text)
    if (parsed.error) {
      await deps.note(task.id, t('经验提炼失败：模型的回复格式不对，没有重试'), {
        error: `${parsed.error}\n\n${res.text.slice(0, 2000)}`,
      })
      return 'error'
    }
    if (!parsed.items.length) return 'none'
    const vcs = (await detectVcs(project.path).catch(() => null))?.vcs
    const branch = vcs === 'p4' || vcs === 'svn' ? branchNameOf(project.path) : ''
    const shaped: { item: ProjectExperience; update?: string }[] = []
    const dropped: { title: string; why: string }[] = []
    const roots = await pathRoots(project, agents, vcs)
    for (const it of parsed.items) {
      const r = await shapeLearned(it, roots, { branch, taskId: task.id })
      if (r.item) shaped.push({ item: r.item, update: it.op === 'update' ? it.id : undefined })
      else dropped.push({ title: it.title.slice(0, 60), why: r.why ?? '' })
    }
    if (dropped.length) log.info('task', '学到的经验不合规矩，丢掉了', { task: task.id, dropped })
    if (!shaped.length) return 'none'
    const saved = await mutateProjectExperience(project, agents, (items) => {
      let list = items
      const entries: LearnedEntry[] = []
      for (const s of shaped) {
        // 模型点名要更新的那条按 id 合进去；没点名的按「同一件事」判重
        const m = mergeLearned(list, s.item, task.id, s.update)
        list = m.items
        // 两条都并进同一条时只列一行：快照用最后的样子，并入前用第一次之前的样子
        const prev = entries.find((x) => x.id === m.id)
        if (prev) prev.snapshot = m.item
        else entries.push({ id: m.id, op: m.added ? 'add' : 'merge', snapshot: m.item, before: m.before })
      }
      return { items: list, result: entries }
    })
    if (!saved.ok) {
      await deps.note(task.id, t('学到的经验没能保存'), { error: saved.error })
      return 'error'
    }
    await deps.note(
      task.id,
      t('学到经验：{titles}', { titles: saved.result.map((x) => x.snapshot.title).join('；') }),
      { learned: { reason, items: saved.result, dropped: dropped.slice(0, 4), full: undefined } },
    )
    return 'learned'
  }

  return { schedule, learn }
}

/**
 * Agent 用 knowledge_record 记一条（用户发 /learn 让它学一件事）：和自动学到的走同一套整理（字数、路径必须存在），
 * 带 id 时更新那一条，否则同一件事合进已有的、不是就新加。用户点名要学的，标成「手动」
 */
export async function recordExperience(
  project: Project,
  agents: Agent[],
  input: ExperienceInput,
  taskId: string,
): Promise<{
  ok: boolean
  info: string
  /** 没记下的原因，给用户看（info 里还带着给 Agent 的下一步） */ why?: string
}> {
  const kind = EXPERIENCE_KINDS.find((k) => k === input.kind)
  if (!kind) return { ok: false, info: `kind 只能是 ${EXPERIENCE_KINDS.join(' / ')}` }
  const vcs = (await detectVcs(project.path).catch(() => null))?.vcs
  const branch = vcs === 'p4' || vcs === 'svn' ? branchNameOf(project.path) : ''
  const r = await shapeLearned(
    {
      op: input.id ? 'update' : 'add',
      id: input.id ?? '',
      kind,
      title: input.title.trim(),
      body: input.body.trim(),
      keywords: input.keywords,
      paths: input.paths,
    },
    await pathRoots(project, agents, vcs),
    { branch, taskId },
  )
  if (!r.item) return { ok: false, info: `没记下：${r.why}。按「经验记什么」改好再记`, why: r.why }
  const item = { ...r.item, source: 'user' as const }
  const saved = await mutateProjectExperience(project, agents, (items) => {
    if (input.id && !items.some((x) => x.id === input.id)) return { items, result: '' }
    const m = mergeLearned(items, item, taskId, input.id ?? '')
    return { items: m.items, result: m.id }
  })
  if (!saved.ok) return { ok: false, info: saved.error }
  if (!saved.result)
    return { ok: false, info: `没有 id 为 ${input.id} 的经验：先用 knowledge_lookup 查到它的 id，新记一条就不带 id` }
  return { ok: true, info: `已记下经验（id: ${saved.result}）：${item.title}` }
}
