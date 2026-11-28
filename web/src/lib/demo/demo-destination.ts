import type { KnowledgeDestinations } from '@shared/api-contract/knowledge'
import { knowledgeContract as K } from '@shared/api-contract/knowledge'
import { AGENTS_FILE, withAgentsRules, type AgentsPreview } from '@shared/knowledge/agents-block'
import { promoteLessons, restoreLesson } from '@shared/knowledge/destination'
import {
  agentsPreviewOf,
  checkSkillDraft,
  destinationView,
  pickLessons,
  skillDraftFor,
} from '@shared/knowledge/destination-view'
import { lessonSuggestions } from '@shared/knowledge/lifecycle'
import type { KnowledgeSkill } from '@shared/knowledge/skill-draft'
import { lessonExtras, type Project, type ProjectLesson } from '@shared/schema'
import { demoKnowledgeHits } from './demo-experience'

/**
 * 演示版的知识页「去处」（对应 server/knowledge/destination-routes.ts）：分组、草稿、预览都调 shared 里的同一份逻辑，
 * 技能和 AGENTS.md 存在内存里（每个项目一份），写入后改的是演示项目列表里那一份教训。演示数据不翻译
 */
const AGENTS_TEXT = `# 商城前台 · 开发约定

- 开发都在 dev 分支上做，不直接改 main。
- 接口改动先改 src/api/types.ts。
`

const DEMO_SKILL = (): KnowledgeSkill => ({
  name: 'checkout-rules',
  description: '改 src/pages/checkout/** 时（由 1 条项目教训打包）',
  lessons: ['demo-lesson-9'],
  createdAt: '2026-11-20T10:00:00.000Z',
  updatedAt: '2026-11-20T10:00:00.000Z',
  body: '# 结算 的规则\n\n## 1. 结算页的价格只从 usePrice 取\n结算页组件不自己拼价格，统一从 usePrice 取。',
  file: 'docs/agent-knowledge/skills/checkout-rules/SKILL.md',
})

/**
 * 演示项目「商城前台」里给「去处」用的教训：两条和 demo-lesson-2 同属 #支付，凑够打包成技能；
 * 一条推了还犯、认得出命令的转钩子；一条已经打包进技能 checkout-rules、之后又犯了一次（命中在 demo-experience.ts）
 */
export function demoDestinationLessons(): ProjectLesson[] {
  return [
    {
      id: 'demo-lesson-6',
      title: '退款金额以支付回调里的实付为准',
      rule: '退款算金额读 payment_notify 里的 paid_amount，不用订单上的应付金额（有优惠、分期时两者不同）。',
      paths: ['src/payment/refund/**'],
      tags: ['支付'],
    },
    {
      id: 'demo-lesson-7',
      title: '支付回调先验签再改订单状态',
      rule: '每个 provider 的 notify 处理先调 verifySignature，验不过直接 400，不往下走。',
      paths: ['src/payment/notify/**'],
      tags: ['支付'],
    },
    {
      id: 'demo-lesson-8',
      title: '发布前先跑 npm run build:prod，不直接 npm publish',
      rule: '包要先经过 build:prod 生成 dist，直接 npm publish 会把源码目录发出去。',
      wrong: '直接 npm publish',
      triggers: { commands: ['npm publish'], errors: [], intents: [] },
      paths: [],
      tags: ['发布'],
    },
    {
      id: 'demo-lesson-9',
      title: '结算页的价格只从 usePrice 取',
      rule: '结算页组件不自己拼价格，统一从 usePrice 取（它处理了优惠、运费和分期手续费）。',
      paths: ['src/pages/checkout/**'],
      tags: ['结算'],
      status: 'promoted' as const,
      promotedTo: {
        kind: 'skill' as const,
        ref: 'checkout-rules',
        at: '2026-11-20T10:00:00.000Z',
        violated: 0,
      },
    },
  ].map((x) => ({
    ...lessonExtras(),
    cause: '',
    enabled: true,
    source: 'agent' as const,
    taskId: '',
    createdAt: '2026-08-01T10:00:00.000Z',
    updatedAt: '',
    history: [],
    ...x,
  }))
}

const store = new Map<string, { agents: string; skills: KnowledgeSkill[] }>()
const stateOf = (id: string) => store.get(id) ?? store.set(id, { agents: AGENTS_TEXT, skills: [DEMO_SKILL()] }).get(id)!

type Write = { ok: boolean; info: string; project?: Project }

/** 交给这里的路径（/projects/:id/knowledge/<这些>）；转钩子走 distill 接口，按请求体认出来 */
export const DESTINATION_PATHS = new Set([
  'destinations',
  'skill-draft',
  'skills',
  'agents-preview',
  'agents',
  'restore',
  'hook',
])
export const knowledgeWhat = (seg: string[], body: unknown) => {
  const what = seg[3] ?? ''
  return what === 'distill' && (body as { target?: string } | undefined)?.target === 'hook' ? 'hook' : what
}

export function demoDestinations(
  project: Project | undefined,
  what: string,
  body: unknown,
  save: (p: Project) => Project,
): KnowledgeDestinations | ReturnType<typeof skillDraftFor> | AgentsPreview | Write | { error: string } {
  if (!project) return { error: '项目不存在' }
  const st = stateOf(project.id)
  const hits = demoKnowledgeHits()
  const lessons = project.lessons
  const mutate = (fn: (ls: ProjectLesson[]) => ProjectLesson[], info: string): Write => ({
    ok: true,
    info,
    project: save({ ...project, lessons: fn(lessons), updatedAt: new Date().toISOString() }),
  })
  const at = new Date().toISOString()
  if (what === 'destinations')
    return destinationView(
      lessons,
      hits.lessons,
      lessonSuggestions(lessons, hits.lessons, hits.stale.lessons),
      st.agents,
      st.skills,
    )
  if (what === 'skill-draft') {
    const b = K.skillDraft.body.parse(body)
    const picked = pickLessons(lessons, b.lessonIds)
    return typeof picked === 'string' ? { error: picked } : skillDraftFor(picked, b.label, st.skills)
  }
  if (what === 'skills') {
    const b = K.writeSkill.body.safeParse(body)
    if (!b.success) return { ok: false, info: '技能的名字、说明或正文不对' }
    const bad = checkSkillDraft(lessons, b.data)
    if (bad) return { ok: false, info: bad }
    const file = `docs/agent-knowledge/skills/${b.data.name}/SKILL.md`
    const old = st.skills.find((s) => s.name === b.data.name)
    const skill: KnowledgeSkill = {
      ...b.data,
      lessons: [...new Set([...(old?.lessons ?? []), ...b.data.lessons])],
      createdAt: old?.createdAt ?? at,
      updatedAt: at,
      file,
    }
    st.skills = [...st.skills.filter((s) => s !== old), skill].sort((a, c) => a.name.localeCompare(c.name))
    return mutate(
      (ls) => promoteLessons(ls, b.data.lessons, { kind: 'skill', ref: skill.name, at }, hits.lessons),
      `（演示）已写入技能 ${skill.name}（${file}）`,
    )
  }
  if (what === 'agents-preview' || what === 'agents') {
    const b = K.writeAgents.body.parse(body)
    const picked = pickLessons(lessons, b.lessonIds)
    if (typeof picked === 'string') return what === 'agents' ? { ok: false, info: picked } : { error: picked }
    const pv = agentsPreviewOf(AGENTS_FILE, st.agents, picked)
    if (what === 'agents-preview') return pv
    if (pv.over) return { ok: false, info: '写进去后面板那一段超过上限：先把旧条目打包成技能或转成钩子' }
    st.agents = withAgentsRules(st.agents, picked)
    return mutate(
      (ls) => promoteLessons(ls, b.lessonIds, { kind: 'agents', ref: AGENTS_FILE, at }, hits.lessons),
      `（演示）已写进项目根目录的 AGENTS.md（${picked.length} 条）`,
    )
  }
  // 「转成钩子」（POST …/knowledge/distill，target=hook）：演示版不写钩子，只把教训标成已沉淀
  if (what === 'hook') {
    const id = (body as { lessonId?: string } | undefined)?.lessonId ?? ''
    const l = lessons.find((x) => x.id === id)
    if (!l) return { ok: false, info: '这条教训已经不在了' }
    return mutate(
      (ls) => promoteLessons(ls, [id], { kind: 'hook', ref: 'demo-hook', at }, hits.lessons),
      `（演示）已转成钩子：教训：${l.title}`,
    )
  }
  if (what === 'restore') {
    const { lessonId } = K.restore.body.parse(body)
    const l = lessons.find((x) => x.id === lessonId)
    if (!l) return { ok: false, info: '这条教训已经不在了' }
    if (l.promotedTo?.kind === 'skill')
      st.skills = st.skills.map((s) =>
        s.name === l.promotedTo?.ref ? { ...s, lessons: s.lessons.filter((x) => x !== lessonId) } : s,
      )
    return mutate((ls) => restoreLesson(ls, lessonId), '（演示）已恢复单条推送')
  }
  return { error: '没有这个接口' }
}
