/**
 * 知识页「去处」：教训该沉淀到哪（钩子 → 停用 → 技能 → AGENTS.md）、技能草稿、AGENTS.md 里面板那一段的读写、
 * 沉淀后又犯的计数、恢复单条推送。运行：npm run test:unit
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ProjectLesson } from '../schema.ts'
import { agentsOver, readAgentsBlock, withAgentsRules } from './agents-block.ts'
import {
  DESTINATION_RULES,
  destinations,
  lessonTopic,
  pathTopic,
  promoteLessons,
  restoreLesson,
  settledLessons,
} from './destination.ts'
import { destinationView, pickLessons } from './destination-view.ts'
import { renderSkillFile, skillDraft, skillFileBody, skillNameOf, SKILL_NAME_RE } from './skill-draft.ts'

const lesson = (id: string, extra: Record<string, unknown> = {}) =>
  ProjectLesson.parse({ id, title: `规则 ${id}`, rule: `做法 ${id}`, createdAt: '', ...extra })
const hit = (count: number, helped = 0, violated = 0, taskIds: string[] = []) => ({
  count,
  lastAt: '',
  taskIds,
  helped,
  violated,
  missed: 0,
})

test('主题：标签优先，其次两层目录，再其次命令前两个词；只有一层目录的不算', () => {
  assert.equal(pathTopic('src/cart/**'), 'src/cart')
  assert.equal(pathTopic('src/cart/a.ts'), 'src/cart')
  assert.equal(pathTopic('src/**'), '')
  assert.equal(pathTopic('README.md'), '')
  assert.deepEqual(lessonTopic(lesson('a', { tags: ['ui'], paths: ['src/cart/**'] })), { key: 'tag:ui', label: '#ui' })
  assert.deepEqual(lessonTopic(lesson('a', { paths: ['web/src/x.tsx'] })), { key: 'path:web/src', label: 'web/src' })
  assert.deepEqual(lessonTopic(lesson('a', { triggers: { commands: ['npm run lint --fix'] } })), {
    key: 'cmd:npm run',
    label: 'npm run',
  })
  assert.equal(lessonTopic(lesson('a')), null)
})

test('去处按顺序判：推了还犯又认得出命令 → 钩子；同主题够多 → 技能；全局常帮上 → AGENTS.md；其余不动', () => {
  const ui = ['u1', 'u2', 'u3'].map((id) => lesson(id, { paths: ['web/src/ui/**'] }))
  const ls = [
    lesson('h', { triggers: { commands: ['npm publish'] } }),
    ...ui,
    lesson('g'),
    lesson('p', { status: 'pinned' }),
    lesson('lone'),
    lesson('done', { status: 'promoted' }),
  ]
  const hits = {
    h: hit(5, 0, DESTINATION_RULES.hookViolated),
    u1: hit(1),
    u2: hit(1),
    u3: hit(1),
    g: hit(4, 2, 0, ['t1', 't2', 't3']),
    lone: hit(9),
  }
  const gs = destinations(ls, hits)
  assert.deepEqual(
    gs.map((g) => [g.kind, g.lessonIds]),
    [
      ['hook', ['h']],
      ['skill', ['u1', 'u2', 'u3']],
      ['agents', ['g', 'p']],
    ],
  )
  assert.equal(gs[1].label, 'web/src')
  // 推得不够多的主题不打包
  assert.ok(!destinations(ls, { ...hits, u1: hit(0), u2: hit(0), u3: hit(1) }).some((g) => g.kind === 'skill'))
  // AGENTS.md 那一段满了就不再建议
  assert.ok(!destinations(ls, hits, [], DESTINATION_RULES.agentsMaxRules).some((g) => g.kind === 'agents'))
  // 有路径或命令的不进 AGENTS.md（交给技能或单条推）
  assert.ok(!destinations([lesson('x', { paths: ['a/b/c.ts'] })], { x: hit(9, 9, 0, ['1', '2', '3']) }).length)
})

test('停用沿用 lifecycle 的建议；已经归到钩子的不重复', () => {
  const ls = [lesson('s'), lesson('h', { triggers: { commands: ['npm publish'] } })]
  const gs = destinations(ls, { h: hit(3, 0, 3) }, [
    { id: 's', action: 'stale', why: '管的路径都不在了' },
    { id: 'h', action: 'stale', why: '很久没用' },
  ] as never)
  assert.deepEqual(
    gs.map((g) => [g.kind, g.lessonIds, g.why]),
    [
      ['hook', ['h'], gs[0].why],
      ['stale', ['s'], '管的路径都不在了'],
    ],
  )
})

test('沉淀：记下去处和当时的「推了还犯」，之后又犯的单独计；恢复后回到生效、去掉记录', () => {
  const ls = [lesson('a'), lesson('b')]
  const promoted = promoteLessons(ls, ['a'], { kind: 'skill', ref: 'ui-rules', at: '2026-11-28' }, { a: hit(3, 0, 2) })
  assert.equal(promoted[0].status, 'promoted')
  assert.deepEqual(promoted[0].promotedTo, { kind: 'skill', ref: 'ui-rules', at: '2026-11-28', violated: 2 })
  assert.equal(promoted[1].status, 'active')
  const settled = settledLessons(promoted, { a: hit(5, 0, 5) })
  assert.deepEqual(
    settled.map((s) => [s.id, s.regressed]),
    [['a', 3]],
  )
  const back = restoreLesson(promoted, 'a')
  assert.equal(back[0].status, 'active')
  assert.equal(back[0].promotedTo, undefined)
  // 存盘往返：promotedTo 认得出来，坏值丢掉不挡读
  assert.deepEqual(ProjectLesson.parse(JSON.parse(JSON.stringify(promoted[0]))).promotedTo, promoted[0].promotedTo)
  assert.equal(ProjectLesson.parse({ ...promoted[0], promotedTo: { kind: 'x' } }).promotedTo, undefined)
})

test('技能草稿：名字合法、避开已有的；正文每条一节、记来源；SKILL.md 往返', () => {
  assert.equal(skillNameOf('web/src'), 'web-src-rules')
  assert.equal(skillNameOf('web/src', ['web-src-rules']), 'web-src-rules-2')
  assert.match(skillNameOf('#界面'), /^rules-[0-9a-z]{6}$/)
  const ls = [
    lesson('a', { paths: ['web/src/ui/**'], wrong: '自己写颜色', cause: '返工过' }),
    lesson('b', { paths: ['web/src/ui/**'], triggers: { commands: ['npm run lint'] } }),
  ]
  const d = skillDraft(ls, 'web/src')
  assert.ok(SKILL_NAME_RE.test(d.name))
  assert.deepEqual(d.lessons, ['a', 'b'])
  assert.ok(
    d.body.includes('## 1. 规则 a') && d.body.includes('错的做法：自己写颜色') && d.body.includes('来源教训：a b'),
  )
  assert.ok(d.description.includes('web/src/ui/**'))
  const file = renderSkillFile(d)
  assert.ok(file.startsWith(`---\nname: ${d.name}\n`))
  assert.equal(skillFileBody(file), d.body.trim())
})

test('AGENTS.md：没有那一段时追加在末尾，已有时同 id 替换、新的接在后面，其余原文一个字不动', () => {
  const orig = '# 项目\r\n\r\n手写的规则\r\n'
  const once = withAgentsRules(orig, [lesson('a', { wrong: '直接改 main' })])
  assert.ok(once.startsWith('# 项目\r\n\r\n手写的规则\r\n'), '原文不动、换行跟随原文件')
  assert.ok(!once.replace(/\r\n/g, '').includes('\n'), '没有混进 LF')
  let b = readAgentsBlock(once)
  assert.deepEqual(b.ids, ['a'])
  assert.ok(b.lines[0].includes('规则 a：做法 a（别这样：直接改 main）'))
  const twice = withAgentsRules(once.replace('手写的规则', '手写的规则（改过）'), [
    lesson('a', { rule: '新做法' }),
    lesson('b'),
  ])
  b = readAgentsBlock(twice)
  assert.deepEqual(b.ids, ['a', 'b'])
  assert.ok(b.lines[0].includes('新做法'))
  assert.ok(twice.includes('手写的规则（改过）'))
  assert.equal(twice.split('agent-panel:knowledge 由').length, 2, '只有一段')
  const many = withAgentsRules(
    '',
    Array.from({ length: DESTINATION_RULES.agentsMaxRules + 1 }, (_, i) => lesson(`x${i}`)),
  )
  assert.equal(agentsOver(many).over, true)
})

test('去处页视图：AGENTS.md 那一段的条数算进上限；按 id 取教训，缺了的报错', () => {
  const ls = [lesson('g'), lesson('p', { status: 'pinned' })]
  const text = withAgentsRules('', [lesson('old')])
  const v = destinationView(ls, {}, [], text, [])
  assert.equal(v.agents.rules, 1)
  assert.deepEqual(
    v.groups.map((g) => g.lessonIds),
    [['p']],
  )
  assert.deepEqual(
    (pickLessons(ls, ['p', 'g']) as ProjectLesson[]).map((l) => l.id),
    ['p', 'g'],
  )
  assert.equal(typeof pickLessons(ls, ['nope']), 'string')
})
