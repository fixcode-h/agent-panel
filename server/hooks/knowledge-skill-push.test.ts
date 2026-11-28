/**
 * push-lessons 钩子里「已沉淀成技能」的部分：对上技能里任何一条来源教训就推整份技能、同一个技能只推一次，
 * 技能文件不在了的退回成单条推。运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'panel-skillpush-data-'))

const { Project, ProjectLesson } = await import('../../shared/schema.ts')
const { pathLessons } = await import('../../shared/knowledge/push.ts')
const { writeKnowledgeSkill } = await import('../knowledge/skills.ts')
const { agentsMembers, skillMembers, skillPush } = await import('./knowledge-skill-push.ts')

test('技能里的来源教训对上时推整份技能，同一个对话只推一次；技能不在了的退回单条', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'panel-skillpush-'))
  mkdirSync(path.join(dir, '.git'))
  try {
    const p = Project.parse({ id: 'p1', name: '项目', path: dir, createdAt: '', updatedAt: '', knowledgeInRepo: true })
    const promoted = (id: string, ref: string) =>
      ProjectLesson.parse({
        id,
        title: `规则 ${id}`,
        rule: `做法 ${id}`,
        paths: ['web/src/ui/**'],
        status: 'promoted',
        promotedTo: { kind: 'skill', ref, at: '', violated: 0 },
      })
    const ls = [
      promoted('a', 'ui-rules'),
      promoted('b', 'ui-rules'),
      promoted('o', 'gone-rules'),
      ProjectLesson.parse({
        id: 'g',
        title: '全局',
        status: 'promoted',
        promotedTo: { kind: 'agents', ref: 'AGENTS.md' },
      }),
    ]
    await writeKnowledgeSkill(p, [], {
      name: 'ui-rules',
      description: '改界面时',
      lessons: ['a', 'b'],
      body: '# 界面规则\n\n照做',
    })
    const members = skillMembers(ls)
    assert.deepEqual(
      members.map((l) => l.id),
      ['a', 'b', 'o'],
    )
    assert.deepEqual(
      agentsMembers(ls).map((l) => l.id),
      ['g'],
    )
    // 单条推送的匹配不认已沉淀的，当成生效的才对得上
    assert.equal(pathLessons(ls, 'web/src/ui/x.tsx').length, 0)
    const hits = pathLessons(members, 'web/src/ui/x.tsx')
    assert.deepEqual(hits.map((h) => h.id).sort(), ['a', 'b', 'o'])

    const sp = skillPush({ project: p, agents: [] })
    const seen = new Set<string>()
    const r = await sp.deliver(hits, members, seen)
    assert.equal(r.texts.length, 1)
    assert.ok(r.texts[0].includes('ui-rules') && r.texts[0].includes('# 界面规则'))
    assert.deepEqual(r.hitIds.sort(), ['a', 'b'])
    assert.deepEqual(
      r.orphans.map((h) => h.id),
      ['o'],
    )
    assert.ok(r.seenIds.includes('skill:ui-rules') && r.seenIds.includes('a') && r.seenIds.includes('b'))
    r.seenIds.forEach((id) => seen.add(id))
    const again = await sp.deliver(
      hits.filter((h) => !seen.has(h.id)),
      members,
      seen,
    )
    assert.equal(again.texts.length, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
