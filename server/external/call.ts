/**
 * 面板外的 Agent 调一次工具（ADR 0114）：认会话 → 找工具 → 认项目 → 同样的接上 → 查权限表、要问就弹 → 进任务箱 → 等 45 秒。
 * 顺序不能换：没开放的不能走到弹窗，没问过的不能走到执行。取消和断开怎么算见 finish()
 */
import { createHash, randomUUID } from 'node:crypto'
import { CAP_MS, TEXT_MAX, TOTAL_MS, WAIT_MS } from '../../shared/external/limits.ts'
import { SPENT_HEADER } from '../../shared/external/protocol.ts'
import type { PermLevel } from '../../shared/mounts/meta.ts'
import { PANEL_ID } from '../../shared/mounts/panel-groups.ts'
import type { Project } from '../../shared/schema.ts'
import { log } from '../log.ts'
import { checkedItems } from '../mounts/index.ts'
import { runPluginTool } from '../plugins/call/run-tool.ts'
import { SessionEndError, type EndpointCallCtx } from '../plugins/mcp-endpoint/http.ts'
import type { JobRun } from '../plugins/mcp-endpoint/job-box.ts'
import { mcpText } from '../plugins/mcp-endpoint/rpc.ts'
import type { McpResult } from '../plugins/sdk.ts'
import { wrongChoice } from './args.ts'
import { popupOf } from './ask.ts'
import { budgetOf } from './budget.ts'
import { toolsFor } from './catalog.ts'
import { openGate, type Gate } from './gate.ts'
import { jobBox, type ExtJob, type ExtJobBox } from './jobs.ts'
import { PANEL_JOB } from './job-tool.ts'
import { panelJob, waitJob, withLead, type Waiting } from './job-wait.ts'
import { notOpenText } from './not-open.ts'
import { outDirOf, saveOut } from './out-files.ts'
import { projectAt } from './projects.ts'
import { sessionOf, type ExtSession } from './sessions.ts'
import type { ExtTool } from './sources/source.ts'

/** 单测换成假的、短的；不写就是真的 */
export interface CallDeps {
  box: ExtJobBox
  toolsFor: (c: { session: ExtSession; project?: Project; want?: string; only: string }) => Promise<{
    tools: ExtTool[]
    blocked: Record<string, string>
  }>
  projectAt: typeof projectAt
  checked: (cli: string) => Promise<ReadonlySet<string>>
  /** 每一行现在是哪一档、叫什么，不写读权限表 */
  level?: (fullId: string) => PermLevel
  label?: (fullId: string) => string
  capMs: number
  totalMs: number
}

// 端到端测试把封顶改短，不用真等 45 秒
const capMs = Number(process.env.AGENT_PANEL_OUTSIDE_CAP_MS) || CAP_MS
const REAL: CallDeps = { box: jobBox, toolsFor, projectAt, checked: checkedItems, capMs, totalMs: TOTAL_MS } // 模块状态：常量，加载后不改

/** 键的顺序不一样也算同一份参数 */
function sorted(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sorted)
  if (!v || typeof v !== 'object') return v
  return Object.fromEntries(
    Object.entries(v)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, x]) => [k, sorted(x)]),
  )
}

/** 一次调用从头到尾要用的 */
interface Call {
  d: CallDeps
  w: Waiting
  ctx: EndpointCallCtx
  session: ExtSession
  x: ExtTool
  args: Record<string, unknown>
  perms: readonly string[]
  what: string
  project?: Project
  /** 会改东西的才有：同一个会话里一样的算同一件事 */
  same?: string
  /** 什么时候调来的 */
  at: number
}

const SAME = '和正在做的那次是同一个调用，没有再做一遍。'
const SAME_STOPPING = '没有执行：上一次同样的调用刚取消、还没停下，先看现状再决定。'
const SAME_ASKING = '没有执行：同样的调用正等着用户确认，没有再问一遍。等用户点完再调一次。'

const onlyReads = (perms: readonly string[]) => perms.length > 0 && perms.every((p) => p.endsWith('.read'))

const textOf = (r: McpResult) => r.content.flatMap((c) => (c.type === 'text' ? [c.text] : [])).join('\n')

/** 日志只记谁调了什么、多久、成没成：参数和结果里可能有用户的东西 */
function note(c: Pick<Call, 'session' | 'project' | 'x'>, how: string, from: number) {
  const who = { session: c.session.id, project: c.project?.name ?? '' }
  log.info('external', `${c.x.name} ${how}`, { ...who, ms: Date.now() - from })
}

/** 作业本身：跑工具。不看这次调用还在不在，只听任务箱的取消 */
async function work(c: Call, gate: Gate, run: JobRun): Promise<McpResult> {
  const { session, x } = c
  const from = Date.now()
  const owner = x.pluginId ?? PANEL_ID
  const { result } = await runPluginTool({
    pluginId: owner,
    tool: x.tool,
    args: c.args,
    signal: run.signal,
    untilStopped: true,
    saveFull: saveOut(session.id),
    // 插件里读结构的工具（蓝图、属性表）自己截到 12000 字，这里不能再截短
    ...(owner === PANEL_ID && { limit: TEXT_MAX }),
    ctx: (signal) => ({
      taskId: session.id,
      callId: randomUUID(),
      signal,
      confirm: gate.confirm(run.ask),
      origin: { kind: 'external', cli: session.cli, cliName: session.cliName },
      outDir: () => outDirOf(session.id),
      waitMs: WAIT_MS,
      progress: (text) => {
        if (signal.aborted) return
        run.note(String(text))
        c.ctx.progress(String(text))
      },
    }),
  })
  const stopped = run.signal.aborted && !!result.isError
  note(c, stopped ? '取消了' : result.isError ? '出错' : '做完', from)
  if (stopped) throw new Error(textOf(result))
  return result
}

/** 问过、同意了才登记作业。返回文字的是没执行 */
async function open(c: Call): Promise<ExtJob | string> {
  const { d, x, session, project, w } = c
  const gate = openGate({
    perms: c.perms,
    owner: x.pluginId ?? PANEL_ID,
    what: c.what,
    cliName: session.cliName,
    popup: w.popup,
    ...(project && { project: project.name }),
    level: d.level,
    label: d.label,
  })
  const ok = await gate.before()
  if (!ok.ok) {
    note(c, '没有执行', c.at)
    return ok.text
  }
  // 等用户点的时候这次调用已经没了：没人收结果，也可能是用户不要了
  if (c.ctx.signal.aborted) return '没有执行：这次调用已经取消或断开了。'
  const lane = x.exclusive && !onlyReads(c.perms) ? `${project?.id ?? ''}\n${x.exclusive}` : undefined
  return d.box.start({ owner: session.id, title: c.what, tool: x.name, same: c.same, lane }, (run) =>
    work(c, gate, run),
  )
}

/**
 * 等结果，顺带分清这次调用是怎么没的：
 * - 用户按了 Esc（普通 Error）：不要了，作业一起停。工具不理会的，留到它真的停下；
 * - 会话没了（断线、转接程序退出、面板要退出）：只是不等了，作业照跑，同一个会话号回来还取得到
 */
async function finish(c: Call, id: string): Promise<McpResult> {
  const { signal } = c.ctx
  const out = await waitJob(c.w, id)
  if (signal.aborted && !(signal.reason instanceof SessionEndError)) c.d.box.cancel(c.session.id, id)
  return out
}

export function createOutsideCalls(over: Partial<CallDeps> = {}) {
  const d = { ...REAL, ...over }
  /** 正在问、还没登记成作业的（会话 + 同一件事）：同时来的两条一样的只问一次 */
  const opening = new Map<string, Promise<ExtJob | string>>()

  const keyOf = (c: Call) => `${c.session.id}\n${c.same}`

  /** 正在做的那一个 */
  const joinJob = async (c: Call, old: ExtJob) =>
    old.stopping ? mcpText(SAME_STOPPING, true) : withLead(await finish(c, old.id), SAME)

  /** 还在问用户的那一个：等他点完，他点了什么这次也照那个算 */
  async function joinOpening(c: Call, going: Promise<ExtJob | string>): Promise<McpResult> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const ms = Math.min(d.capMs, c.w.budget.left())
    const late = new Promise<undefined>((r) => (timer = setTimeout(() => r(undefined), ms)))
    const got = await Promise.race([going, late])
    clearTimeout(timer)
    if (got === undefined) return mcpText(SAME_ASKING, true)
    return typeof got === 'string' ? mcpText(got, true) : withLead(await finish(c, got.id), SAME)
  }

  /**
   * 会改东西的：已经有一样的在做、在问，就接上那一个。不能写成 async：要当场就知道有没有，
   * 不然同时来的两条都当自己是第一个，用户会被问两遍
   */
  function join(c: Call): Promise<McpResult> | undefined {
    if (c.same === undefined) return undefined
    const old = d.box.running(c.session.id, c.same)
    if (old) return joinJob(c, old)
    const going = opening.get(keyOf(c))
    return going && joinOpening(c, going)
  }

  async function start(c: Call): Promise<McpResult> {
    const joined = join(c)
    if (joined) return joined
    const key = keyOf(c)
    const going = open(c)
    if (c.same !== undefined) opening.set(key, going)
    try {
      const got = await going
      return typeof got === 'string' ? mcpText(got, true) : await finish(c, got.id)
    } finally {
      if (opening.get(key) === going) opening.delete(key)
    }
  }

  /** 找到工具，拼出这一次调用；不能执行的返回原因 */
  async function prepare(
    name: string,
    args: Record<string, unknown>,
    ctx: EndpointCallCtx,
    session: ExtSession,
    w: Waiting,
  ): Promise<Call | string> {
    const at = Date.now()
    const want = typeof args.project === 'string' ? args.project.trim() || undefined : undefined
    const { project } = await d.projectAt(session.cwd, want)
    if (project) session.project = project
    const { tools, blocked } = await d.toolsFor({ session, project, want, only: name })
    const x = tools.find((v) => v.name === name)
    if (!x) return notOpenText(name, { cliName: session.cliName, checked: await d.checked(session.cli) })
    if (blocked[name]) return blocked[name]
    const wrong = wrongChoice(x.tool.inputSchema, args)
    if (wrong) return wrong
    const perms = x.perms(args)
    // 目录和 project 原文也算进去：有自己项目表的插件，同样的参数在两个目录里做的不是同一件事
    const thing = JSON.stringify([name, project?.id, want, session.cwd, sorted(args)])
    const same = x.tool.readOnly || onlyReads(perms) ? undefined : createHash('sha1').update(thing).digest('hex')
    return { d, w, ctx, session, x, args, perms, what: x.what(args), project, same, at }
  }

  /** 一次 tools/call */
  return async function callOutside(
    name: string,
    args: Record<string, unknown>,
    ctx: EndpointCallCtx,
  ): Promise<McpResult> {
    const session = sessionOf({ cli: ctx.client.id, cliName: ctx.client.name }, ctx.headers)
    const spent = Number(ctx.headers[SPENT_HEADER])
    const budget = budgetOf(d.totalMs - (spent > 0 ? spent : 0))
    const popup = popupOf(session, ctx.elicit, { signal: ctx.signal, onOpen: budget.popup, left: budget.left })
    const w: Waiting = { box: d.box, owner: session.id, ctx, popup, budget, capMs: d.capMs }
    try {
      if (name === PANEL_JOB) return await panelJob(w, args)
      const c = await prepare(name, args, ctx, session, w).catch((e: Error) => `没有执行：${e.message}`)
      if (typeof c !== 'string') return await start(c)
      // 名字是对面写的，不会是哪个工具的也可能很长
      log.info('external', '没有执行', { tool: name.slice(0, 60), session: session.id })
      return mcpText(c, true)
    } finally {
      budget.stop()
    }
  }
}

export const callOutside = createOutsideCalls()
