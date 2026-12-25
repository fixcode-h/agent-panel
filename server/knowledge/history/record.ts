import { t } from '../../../shared/i18n.ts'
import { EXP_BODY_MAX, EXP_KEYWORDS_MAX, EXP_PATHS_MAX, EXP_TITLE_MAX } from '../../../shared/experience.ts'
import { lessonOf } from '../../../shared/knowledge/history/lesson.ts'
import { KEYWORD_MAX, type HistoryItem } from '../../../shared/knowledge/history/types.ts'
import { MAX_LESSONS, upsertLesson } from '../../../shared/lessons.ts'
import type { Agent, Project } from '../../../shared/schema.ts'
import { clip } from '../../../shared/text.ts'
import { recordExperience } from '../../experience/learn.ts'
import type { ProjectLessonApi } from '../../projects/lesson-routes.ts'
import { SECRET_RES } from '../../secrets/patterns.ts'
import { updateHistory } from './store.ts'

/** 里面有像真密钥的：教训、经验默认跟着仓库提交，写进去就泄露了 */
const hasSecret = (i: HistoryItem) => {
  const text = [i.title, i.rule, ...i.paths, ...i.commands, ...i.keywords].join('\n')
  return SECRET_RES.some((re) => re.test(text))
}

export interface RecordResult {
  ok: number
  /** 没记下的：是哪条、为什么（直接显示给用户） */
  failed: { title: string; why: string }[]
  /** 记了教训时带上写好的项目：界面拿它更新教训列表 */
  project?: Project
}

/** 把勾上的一批记下来：教训一次写完（一个文件写一次、一次提交），经验一条一条走原来的入口（要查路径在不在） */
export async function recordHistory(
  o: { project: Project; agents: Agent[]; lessons: Pick<ProjectLessonApi, 'mutate'> },
  picked: HistoryItem[],
): Promise<RecordResult> {
  const done = new Map<string, NonNullable<HistoryItem['as']>>()
  const failed: RecordResult['failed'] = []
  let project: Project | undefined
  const safe = picked.filter((i) => !hasSecret(i))
  const why = t('里面像是有密钥，先点「改」去掉再记')
  failed.push(...picked.filter(hasSecret).map((i) => ({ title: clip(i.title, 30), why })))

  const lessons = safe.flatMap((i) => {
    if (i.kind === 'fact') return []
    const r = lessonOf(i)
    if (r.l) return [{ i, l: r.l }]
    failed.push({ title: i.title, why: r.why })
    return []
  })
  if (lessons.length) {
    const saved = new Map<string, string>()
    let full: HistoryItem[] = []
    const r = await o.lessons.mutate(o.project.id, (cur) => {
      saved.clear()
      full = []
      let list = cur
      for (const { i, l } of lessons) {
        const u = upsertLesson(list, l, { why: '从以前的对话里找到' })
        if (u.full) {
          full.push(i)
          continue
        }
        // 同名的会并进原来那条：记的是原来那条的 id
        const before = new Set(list.map((x) => x.id))
        saved.set(i.id, u.added ? l.id : (u.list.find((x) => before.has(x.id) && !list.includes(x))?.id ?? ''))
        list = u.list
      }
      return list
    })
    if (r.ok) {
      project = r.project
      for (const [id, lesson] of saved) done.set(id, { kind: 'lesson', id: lesson })
      const why = t('项目教训已经有 {n} 条，先在项目设置里合并同类项再记', { n: MAX_LESSONS })
      failed.push(...full.map((i) => ({ title: i.title, why })))
    } else failed.push(...lessons.map(({ i }) => ({ title: i.title, why: r.info })))
  }

  for (const i of safe.filter((x) => x.kind === 'fact')) {
    const r: Awaited<ReturnType<typeof recordExperience>> = o.project.path
      ? await recordExperience(
          o.project,
          o.agents,
          {
            kind: i.expKind,
            title: clip(i.title, EXP_TITLE_MAX, { total: true }),
            // 没有说明就空着，不拿原话填：经验也跟着仓库提交
            body: clip(i.rule, EXP_BODY_MAX, { total: true }),
            // 经验靠关键词查：模型没给的用标题
            keywords: (i.keywords.length ? i.keywords : [i.title])
              .map((k) => k.slice(0, KEYWORD_MAX))
              .slice(0, EXP_KEYWORDS_MAX),
            paths: i.paths.slice(0, EXP_PATHS_MAX),
          },
          i.quotes.at(-1)!.task,
        )
      : { ok: false, info: t('这个项目没有目录，存不了经验') }
    if (r.ok) done.set(i.id, { kind: 'experience', id: '' })
    else failed.push({ title: i.title, why: r.why ?? r.info })
  }

  // 没合并过的也算整理过：之后合并时以它为准，新说的并进来，记下了的状态不会丢
  if (done.size)
    await updateHistory(o.project.id, (s) => ({
      ...s,
      items: s.items.map((i) => (done.has(i.id) ? { ...i, state: 'recorded', as: done.get(i.id), sorted: true } : i)),
    }))
  return { ok: done.size, failed, ...(project && { project }) }
}
