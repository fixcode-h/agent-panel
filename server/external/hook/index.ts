/**
 * 外面的 Agent 改文件、跑命令前后和结束前，钩子程序（./main.ts）来问面板：认出是哪个会话、哪个项目，
 * 把勾着的自动保护（./guards.ts）一起问一遍，合成一个回答（ADR 0115）。
 *
 * 出错、超时、认不出项目一律放行：保护没做成，也不能让用户的 Agent 停在那里。
 * 几个限时一层套一层，见 shared/external/hook.ts
 */
import path from 'node:path'
import { getCli } from '../../../shared/clis.ts'
import { GUARD_MS, HOOK_CAP_MS, type HookPost } from '../../../shared/external/hook.ts'
import { externalId, externalName } from '../../../shared/external/ids.ts'
import { CWD_HEADER, SESSION_HEADER } from '../../../shared/external/protocol.ts'
import {
  allowEnd,
  type BeforeEndDecision,
  type BeforeEndInput,
  type HookAnswer,
  type HookFacts,
  type HooksSpec,
} from '../../../shared/hooks/index.ts'
import { dropFields, nativeTool, skipsNative } from '../../../shared/hooks/native.ts'
import { MOUNT_GUARDS, type GuardId } from '../../../shared/mounts/guards.ts'
import { guardItemId } from '../../../shared/mounts/items.ts'
import type { Project } from '../../../shared/schema.ts'
import { answerHook } from '../../hooks/bridge.ts'
import { log } from '../../log.ts'
import { checkedItems } from '../../mounts/index.ts'
import { taskMap } from '../../runtime/task-state.ts'
import { externalDeps } from '../deps.ts'
import { projectInside } from '../projects.ts'
import { sessionOf } from '../sessions.ts'
import { GUARDS, type Guard, type GuardCtx } from './guards.ts'

type Native = Record<string, unknown>
type GuardMap = typeof GUARDS

/** 单测换成短的限时、假的保护 */
export interface HookOptions {
  guards?: GuardMap
  guardMs?: Readonly<Record<GuardId, number>>
  capMs?: number
  /** 这个 Agent 勾着哪些挂载条目 */
  checked?: (cli: string) => Promise<ReadonlySet<string>>
}

/** 一个会话的自动保护。Stop 之后整份丢掉重建：两轮之间用户可能提交、还原过文件，也可能换了检查工具 */
interface Live {
  project: Project
  guards: Map<GuardId, Promise<Guard | undefined>>
  /** 超时之后才出来的说明，下一次带上：检查已经跑完了，不说就没人知道有报错 */
  late: string[]
  /** 工具前的当前目录，按调用 id 记：`cd sub && …` 跑完目录就变了，工具后还要按原来的算 */
  cwds: Map<string, string>
}
const lives = taskMap<Live>('external.hook 会话的自动保护')

/** p 没赶在 ms 之内就用 late() 顶上，p 自己接着跑 */
async function within<T>(p: Promise<T>, ms: number, late: () => T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([p, new Promise<T>((r) => (timer = setTimeout(() => r(late()), ms)))])
  } finally {
    clearTimeout(timer)
  }
}

const text = (v: unknown) => (typeof v === 'string' ? v : '')

const inside = (dir: string, p: string) => {
  const r = path.relative(dir, p)
  return !r.startsWith('..') && !path.isAbsolute(r)
}

/**
 * 在哪个项目里。先按开会话的目录认：项目里面又接了一个项目时，cd 进去再改外面的文件还是同一个项目的事；
 * cd 到别的项目去了才换，哪个项目都不在的（引擎目录）算开会话的那个
 */
async function projectOf(opened: string, now: string) {
  const own = path.isAbsolute(opened) ? await projectInside(opened) : undefined
  return own && inside(own.path, now) ? own : ((await projectInside(now)) ?? own)
}

/**
 * 在项目的上级目录里开的会话（几个项目放在一个目录下）：目录认不出是哪个，要改的文件认得出。
 * 都不管的话，面板没开时还会签出、开着反而漏掉
 */
async function projectOfFile(spec: HooksSpec, native: Native, cwd: string) {
  const tool = nativeTool(spec, native)
  return tool?.kind === 'edit' && tool.paths[0] ? projectInside(path.resolve(cwd, tool.paths[0])) : undefined
}

/** 路径字段换成绝对路径：几个判断都拿项目根当起点，外面的会话常在子目录里开 */
function absolutePaths(spec: HooksSpec, native: Native, cwd: string): Native {
  const { input: field, path: keys } = spec.toolFields
  const input = native[field]
  if (!input || typeof input !== 'object') return native
  const next = { ...(input as Native) }
  for (const k of keys) if (text(next[k])) next[k] = path.resolve(cwd, text(next[k]))
  return { ...native, [field]: next }
}

const joined = (list: HookAnswer[], late: string[]): HookAnswer => ({
  context: [...late.splice(0), ...list.map((a) => a.context)].filter(Boolean).join('\n\n'),
})

/** 这一次要问的几个保护 */
interface Round {
  who: string
  ids: GuardId[]
  live: Live
  ctx: GuardCtx
  guards: GuardMap
  guardMs: Readonly<Record<GuardId, number>>
}

function guardOf(r: Round, id: GuardId) {
  const had = r.live.guards.get(id)
  if (had) return had
  const made = r.guards[id](r.ctx)
  r.live.guards.set(id, made)
  made.catch(() => r.live.guards.delete(id)) // 这次没备好（读不出教训、P4 没应）：下一次重来
  return made
}

/** 问一个保护：没勾、出错、超时都是「不表态」 */
async function ask<T extends object>(
  r: Round,
  id: GuardId,
  fn: (g: Guard) => Promise<T> | undefined,
  onLate?: (x: T) => void,
): Promise<T | undefined> {
  if (!r.ids.includes(id)) return undefined
  const failed = (why: string) => log.warn('external', `自动保护没做成，已放行：${why}`, { guard: id, who: r.who })
  let gone = false
  const work = guardOf(r, id)
    .then((g) => g && fn(g))
    .then((x) => {
      if (gone && x) onLate?.(x)
      return x
    })
    .catch((e: Error) => void failed(e.message))
  return within(work, r.guardMs[id], () => {
    gone = true
    failed(`超过 ${r.guardMs[id] / 1000} 秒`)
    return undefined
  })
}

async function toolBefore(r: Round, facts: HookFacts): Promise<HookAnswer> {
  const keep = (a: HookAnswer) => void (a.context && r.live.late.push(a.context))
  const never = Promise.resolve(false)
  const signing = ask(r, 'p4-open', (g) => g.before?.(facts, never), keep)
  const denied = signing.then((a) => !!a?.deny)
  const rest = r.ids.filter((id) => id !== 'p4-open').map((id) => ask(r, id, (g) => g.before?.(facts, denied), keep))
  const signed = (await signing) ?? {}
  if (signed.deny) {
    // 这次什么都不会改，不等另外两个；它们的话下一次带上：检查那一批已经取走、教训已经记成说过了，丢掉就再也不说
    for (const p of rest) void p.then((a) => a && keep(a))
    return signed
  }
  return joined([signed, ...(await Promise.all(rest)).map((a) => a ?? {})], r.live.late)
}

async function toolAfter(r: Round, facts: HookFacts): Promise<HookAnswer> {
  const keep = (a: HookAnswer) => void (a.context && r.live.late.push(a.context))
  const all = await Promise.all(r.ids.map((id) => ask(r, id, (g) => g.after?.(facts), keep)))
  return joined(
    all.map((a) => a ?? {}),
    r.live.late,
  )
}

/** 只用来补跑检查，一批只拦一次：已经被钩子续过一次的（again）不再拦，不然改不好的报错会让它一直停不下来 */
async function beforeEnd(r: Round, input: BeforeEndInput): Promise<BeforeEndDecision> {
  if (input.again) return allowEnd('again')
  const all = await Promise.all(r.ids.map((id) => ask(r, id, (g) => g.beforeEnd?.(input))))
  return all.find((d) => d?.block) ?? allowEnd('')
}

async function answer(who: { cli: string; cliName: string }, body: HookPost, o: HookOptions): Promise<Native> {
  const spec = getCli(who.cli)?.hooks
  if (!spec || !body.native || typeof body.native !== 'object') return {}
  const native = dropFields(body.native as Native, ['prompt', ...spec.dropInput])
  if (skipsNative(spec, native)) return {}
  const now = text(native.cwd) || body.cwd
  if (!path.isAbsolute(now)) return {}
  const on = await (o.checked ?? checkedItems)(who.cli)
  const ids = MOUNT_GUARDS.map((g) => g.id).filter((id) => on.has(guardItemId(id)))
  if (!ids.length) return {}
  const sid = text(native.session_id) || 'none'
  const project =
    (await projectOf(body.cwd, now)) ??
    (await projectOfFile(spec, native, now)) ??
    lives.get(externalId(who.cli, sid))?.project
  if (!project) return {}

  // 和它调面板工具时是同一个会话：一起过期、一起清
  const session = sessionOf(who, {
    [SESSION_HEADER]: encodeURIComponent(sid),
    [CWD_HEADER]: encodeURIComponent(now),
  })
  const fresh = (late: string[] = []): Live => ({ project, guards: new Map(), late, cwds: new Map() })
  // 查和记挨着，中间不能等别的：一条消息里同时改几个文件时是同时来问的，各建一份就会丢掉先来的那份
  const had = lives.get(session.id)
  const live = had?.project.id === project.id ? had : fresh(had?.late)
  // 没来得及说的留给下一轮
  lives.set(session.id, body.event === 'turn.beforeEnd' ? fresh(live.late) : live)

  const callId = text(native.tool_use_id)
  const cwd = (body.event === 'tool.after' && live.cwds.get(callId)) || now
  if (body.event === 'tool.before' && callId) live.cwds.set(callId, cwd)
  else live.cwds.delete(callId)

  const round: Round = {
    who: externalName(session.id),
    ids,
    live,
    ctx: { ownerId: session.id, cli: who.cli, project, agents: await externalDeps().agents() },
    guards: o.guards ?? GUARDS,
    guardMs: o.guardMs ?? GUARD_MS,
  }
  const r = await answerHook(
    {
      spec,
      beforeEnd: (i) => beforeEnd(round, i),
      on: async (event, facts) => {
        if (!facts.tool) return {}
        const { tool } = facts
        // 补丁里的文件在 input 里换不了，单独换；调用 id 各家都给，定义里没登记的在这里补上
        const paths = tool.paths.map((p) => path.resolve(cwd, p))
        const id = tool.id ?? (callId || undefined)
        const full: HookFacts = { ...facts, cwd, tool: { ...tool, id, paths, path: paths[0] ?? tool.path } }
        return event === 'tool.before' ? toolBefore(round, full) : toolAfter(round, full)
      },
    },
    body.event,
    absolutePaths(spec, native, cwd),
  )
  if (r.deny || r.block)
    log.info('external', '自动保护拦下一次', { who: round.who, project: project.name, event: body.event })
  return (r.output as Native | undefined) ?? {}
}

/** 回的是这个 CLI 要的钩子输出，不表态时是 {}。不抛错；整个最多 60 秒 */
export async function answerExternalHook(
  who: { cli: string; cliName: string },
  body: HookPost,
  o: HookOptions = {},
): Promise<Native> {
  const note = (why: string) => log.warn('external', `钩子没答成，已放行：${why}`, { cli: who.cli, event: body.event })
  const work = answer(who, body, o).catch((e: Error) => {
    note(e.message)
    return {}
  })
  return within(work, o.capMs ?? HOOK_CAP_MS, () => {
    note('超时')
    return {}
  })
}
