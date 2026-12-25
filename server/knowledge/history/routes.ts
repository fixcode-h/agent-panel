import type { Hono } from 'hono'
import { knowledgeHistoryContract as H } from '../../../shared/api-contract/knowledge-history.ts'
import type { ResOf } from '../../../shared/api-contract/define.ts'
import { t } from '../../../shared/i18n.ts'
import { pickTalks, type HistoryTalk } from '../../../shared/knowledge/history/pick.ts'
import { sortable } from '../../../shared/knowledge/history/sort.ts'
import {
  editProblems,
  HISTORY_BATCH,
  RECORDABLE,
  type HistoryItem,
  type HistoryScan,
  type HistoryView,
} from '../../../shared/knowledge/history/types.ts'
import type { Agent, Project } from '../../../shared/schema.ts'
import { startJob } from '../../jobs/registry.ts'
import { log } from '../../log.ts'
import { isPanelSource } from '../../panel/source.ts'
import type { ProjectLessonApi } from '../../projects/lesson-routes.ts'
import { getSettings } from '../../settings.ts'
import type { TalkSource } from '../../tasks/talks.ts'
import { recordHistory } from './record.ts'
import { historyPlan, historyRun } from './run.ts'
import { allGone, scanHistory } from './scan.ts'
import { HISTORY_JOB, readHistory, updateHistory } from './store.ts'
import { writtenRules } from './written.ts'

interface Deps {
  projects: { list(): Promise<Project[]>; get(id: string): Promise<Project | null> }
  agents: { list(): Promise<Agent[]> }
  lessons: Pick<ProjectLessonApi, 'mutate'>
  talks: TalkSource
}

/** 改不了的原因，写成用户看得懂的；对不上哪一条的就是请求本身不对 */
const whyBad = (raw: unknown) => {
  const e = (raw ?? {}) as Record<string, unknown>
  const strs = (v: unknown) => (Array.isArray(v) ? v.map(String) : undefined)
  const str = (v: unknown) => (typeof v === 'string' ? v : undefined)
  const why = editProblems({
    title: str(e.title),
    rule: str(e.rule),
    paths: strs(e.paths),
    commands: strs(e.commands),
    keywords: strs(e.keywords),
  })
  return why.join('；') || t('请求格式不对')
}

/** 「从以前的对话里找」的接口：现在的样子、开始找、记下勾上的、改一条。找的过程是后台作业，进度看后台任务 */
export function knowledgeHistoryRoutes(app: Hono, deps: Deps) {
  /** 每个项目同时只找一次；值是后台作业的 id */
  const running = new Map<string, string>()
  /** 正在记的项目：记完之前不能开始找，合并时拿的是记之前的样子，会把「已经记下」盖回去 */
  const recording = new Set<string>()

  const panelProject = async (items: HistoryItem[]) => {
    if (!items.some((i) => i.kind === 'panel')) return undefined
    for (const p of await deps.projects.list()) if (await isPanelSource(p.path)) return p.id
    return undefined
  }

  async function viewOf(p: Project): Promise<HistoryView> {
    // 先看还在不在找、再读结果：反过来的话刚好这时找完了，页面拿到的是「不在找了」配上一次的结果
    const job = running.get(p.id)
    const [state, talks, settings, agents] = await Promise.all([
      readHistory(p.id),
      deps.talks.list(p.id),
      getSettings(),
      deps.agents.list(),
    ])
    const left = pickTalks(talks, state.convs, 'more')
    const next = left.slice(0, HISTORY_BATCH)
    const { costOf, ...plan } = await historyPlan(await historyRun(p, agents, settings), settings)
    const waiting = state.items.filter((i) => !i.sorted && sortable(i)).length
    const old = state.items.filter((i) => i.sorted && sortable(i)).length
    const cost = (list: HistoryTalk[]) => costOf({ talks: list, convs: state.convs, waiting, old })
    const here = new Set(talks.map((x) => x.id))
    return {
      items: state.items,
      last: state.last,
      cost: state.cost,
      seen: state.convs.filter((c) => c.at).length,
      left: left.length,
      next: next.length,
      // 删掉了的对话再看也看不成
      failed: state.convs.flatMap((c) =>
        c.error && here.has(c.id) ? [{ id: c.id, title: c.title, error: c.error }] : [],
      ),
      running: job,
      ...plan,
      estimate: {
        more: next.length ? cost(next) : undefined,
        retry: cost(pickTalks(talks, state.convs, 'retry').slice(0, HISTORY_BATCH)),
        sort: waiting ? cost([]) : undefined,
      },
      panelProject: await panelProject(state.items),
    }
  }

  /** 开始找；不能开始时返回原因 */
  async function start(p: Project, mode: HistoryScan['mode']): Promise<string> {
    if (running.has(p.id)) return t('已经在找了，等这一次找完')
    if (recording.has(p.id)) return t('正在记，等记完再找')
    // 先占住：下面要读设置、读对话，双击时两次都会走到这里
    running.set(p.id, '')
    try {
      const [state, settings, agents] = await Promise.all([readHistory(p.id), getSettings(), deps.agents.list()])
      const run = await historyRun(p, agents, settings)
      const { by, blocked } = await historyPlan(run, settings)
      if (blocked) return blocked
      const all = await deps.talks.list(p.id)
      const talks = pickTalks(all, state.convs, mode).slice(0, HISTORY_BATCH)
      const bad = new Set(state.convs.filter((c) => c.error).map((c) => c.id))
      if (mode === 'retry' && !talks.length && all.some((x) => x.busy && bad.has(x.id)))
        return t('没看成的这几个对话还在跑，等它们停下来再看')
      if (!talks.length && !state.items.some((i) => !i.sorted)) return t('没有还没看过的对话了')
      const abort = new AbortController()
      const job = startJob({
        source: 'panel',
        projectId: p.id,
        kind: HISTORY_JOB,
        title: t('从以前的对话里找教训 · {project}', { project: p.name }),
        cancel: () => abort.abort(),
      })
      running.set(p.id, job.id)
      void scanHistory({ project: p, source: deps.talks, run, settings, job, signal: abort.signal }, talks, by, () =>
        writtenRules(p, agents),
      )
        .catch(async (e: Error) => {
          log.error('lessons', '从以前的对话里找出错', { project: p.id, error: e.stack ?? e.message })
          job.end(false, e.message)
          const last = { at: new Date().toISOString(), by, total: talks.length, done: 0, stop: 'failed' as const }
          await updateHistory(p.id, (s) => ({ ...s, last: { ...last, error: e.message } })).catch(() => undefined)
        })
        .finally(async () => {
          running.delete(p.id)
          // 上面存完结果推过一次，那时还算「正在找」；放开以后再推一次，页面才会换成结果
          await updateHistory(p.id, (s) => s).catch(() => undefined)
        })
      await updateHistory(p.id, (s) => s)
      return ''
    } finally {
      if (!running.get(p.id)) running.delete(p.id)
    }
  }

  app.get(H.view.path, async (c) => {
    const p = await deps.projects.get(c.req.param('id'))
    if (!p) return c.json({ error: t('项目不存在') }, 404)
    return c.json((await viewOf(p)) satisfies ResOf<typeof H.view>)
  })

  app.post(H.scan.path, async (c) => {
    const p = await deps.projects.get(c.req.param('id'))
    if (!p) return c.json({ error: t('项目不存在') }, 404)
    const body = H.scan.body.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: t('请求格式不对') }, 400)
    const why = await start(p, body.data.mode)
    return why ? c.json({ error: why }, 400) : c.json((await viewOf(p)) satisfies ResOf<typeof H.scan>)
  })

  app.post(H.record.path, async (c) => {
    const p = await deps.projects.get(c.req.param('id'))
    if (!p) return c.json({ error: t('项目不存在') }, 404)
    const body = H.record.body.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: t('请求格式不对') }, 400)
    if (running.has(p.id)) return c.json({ error: t('正在找，等找完再记') }, 409)
    if (recording.has(p.id)) return c.json({ error: t('已经在记了，等这一次记完') }, 409)
    recording.add(p.id)
    try {
      const ids = new Set(body.data.ids)
      const picked = (await readHistory(p.id)).items.filter(
        (i) => ids.has(i.id) && i.state === 'new' && RECORDABLE.includes(i.kind),
      )
      if (!picked.length) return c.json({ error: t('勾上的这几条已经记过或去掉了') }, 400)
      const r = await recordHistory({ project: p, agents: await deps.agents.list(), lessons: deps.lessons }, picked)
      return c.json({ ...r, view: await viewOf(p) } satisfies ResOf<typeof H.record>)
    } finally {
      recording.delete(p.id)
    }
  })

  app.patch(H.edit.path, async (c) => {
    const p = await deps.projects.get(c.req.param('id'))
    if (!p) return c.json({ error: t('项目不存在') }, 404)
    const raw = await c.req.json().catch(() => null)
    const body = H.edit.body.safeParse(raw)
    if (!body.success) return c.json({ error: whyBad(raw) }, 400)
    if (running.has(p.id)) return c.json({ error: t('正在找，等找完再改') }, 409)
    if (recording.has(p.id)) return c.json({ error: t('正在记，等记完再改') }, 409)
    const cur = (await readHistory(p.id)).items.find((i) => i.id === c.req.param('iid'))
    if (!cur) return c.json({ error: t('这一条已经不在了') }, 404)
    if (cur.state === 'recorded') return c.json({ error: t('这一条已经记下了，到教训里改') }, 409)
    const { kind, state } = body.data
    const wrote = Object.keys(body.data).some((k) => k !== 'kind' && k !== 'state')
    // 换了文件的重新核一遍，不是一改就算好了；命令、文件都清空的是用户说哪儿都要照做
    const { paths, commands } = body.data
    const scoped = (paths || commands) && {
      gone: (paths ? await allGone(p.path, { ...cur, ...body.data, paths }) : cur.gone) || undefined,
      lost: undefined,
    }
    await updateHistory(p.id, (s) => ({
      ...s,
      items: s.items.map((i) => {
        if (i.id !== cur.id) return i
        // 动过的算整理过：之后合并时以它为准，用户改好的写法、说过的「记错了」不会被新找到的盖掉
        const next = { ...i, ...body.data, ...scoped, ...(wrote && { edited: true }), sorted: true }
        // 用户说还是要记：不再标「别处写着了」；去掉过的也恢复回来
        return kind && kind !== i.kind ? { ...next, known: undefined, state: state ?? 'new' } : next
      }),
    }))
    return c.json((await viewOf(p)) satisfies ResOf<typeof H.edit>)
  })
}
