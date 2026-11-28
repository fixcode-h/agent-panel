/**
 * 知识页「去处」接口：打包成技能（写 SKILL.md + skill.json，来源教训标成已沉淀）、写进项目根目录的 AGENTS.md
 * （只改面板那一段，超上限拒绝）、恢复单条推送（从技能来源里拿掉）。运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'panel-dest-data-'))

const { Hono } = await import('hono')
const { setLang } = await import('../../shared/i18n.ts')
const { Project, ProjectLesson } = await import('../../shared/schema.ts')
const { projectLessons } = await import('../lessons.ts')
const { loadProjectLessons, saveProjectLessons } = await import('../projects/lessons.ts')
const { destinationRoutes } = await import('./destination-routes.ts')
type ProjectT = import('../../shared/schema.ts').Project

setLang('zh')

async function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), 'panel-dest-'))
  mkdirSync(path.join(dir, '.git'))
  writeFileSync(path.join(dir, 'AGENTS.md'), '# 手写的约定\n\n- 不许改 main\n')
  let p: ProjectT = Project.parse({
    id: 'p1',
    name: '项目',
    path: dir,
    createdAt: '',
    updatedAt: '',
    knowledgeInRepo: true,
  })
  const agents = { list: async () => [] }
  const ls = ['a', 'b', 'c', 'g'].map((id) =>
    ProjectLesson.parse({ id, title: `规则 ${id}`, rule: `做法 ${id}`, paths: id === 'g' ? [] : ['web/src/ui/**'] }),
  )
  await saveProjectLessons(p, [], ls)
  const store = {
    get: async () => p,
    update: async (_id: string, input: import('../../shared/schema.ts').ProjectInput) => {
      p = { ...p, ...input }
      return p
    },
  }
  const app = new Hono()
  destinationRoutes(app, projectLessons(store, { agents }), { projects: store, agents })
  const call = async (method: string, url: string, body?: unknown) => {
    const r = await app.request(url, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
    return (await r.json()) as Record<string, any>
  }
  const lessons = async () => (await loadProjectLessons(p, [])).lessons
  return { dir, call, lessons, done: () => rmSync(dir, { recursive: true, force: true }) }
}

test('打包成技能：写 SKILL.md 和来源记录，来源教训标成已沉淀；恢复后回到生效、从来源里拿掉', async () => {
  const s = await setup()
  try {
    const d = await s.call('POST', '/projects/p1/knowledge/skill-draft', {
      lessonIds: ['a', 'b', 'c'],
      label: 'web/src',
    })
    assert.equal(d.draft.name, 'web-src-rules')
    assert.deepEqual(d.triggers.paths, ['web/src/ui/**'])
    const w = await s.call('POST', '/projects/p1/knowledge/skills', { ...d.draft, description: '改界面时' })
    assert.equal(w.ok, true, w.info)
    const home = path.join(s.dir, 'docs', 'agent-knowledge', 'skills', 'web-src-rules')
    assert.ok(
      readFileSync(path.join(home, 'SKILL.md'), 'utf8').startsWith('---\nname: web-src-rules\ndescription: 改界面时\n'),
    )
    assert.deepEqual(JSON.parse(readFileSync(path.join(home, 'skill.json'), 'utf8')).lessons, ['a', 'b', 'c'])
    const after = await s.lessons()
    assert.deepEqual(
      after.filter((l) => l.status === 'promoted').map((l) => [l.id, l.promotedTo?.kind, l.promotedTo?.ref]),
      [
        ['a', 'skill', 'web-src-rules'],
        ['b', 'skill', 'web-src-rules'],
        ['c', 'skill', 'web-src-rules'],
      ],
    )
    const v = await s.call('GET', '/projects/p1/knowledge/destinations')
    assert.deepEqual(
      v.skills.map((x: { name: string }) => x.name),
      ['web-src-rules'],
    )
    assert.equal(v.settled.length, 3)

    const r = await s.call('POST', '/projects/p1/knowledge/restore', { lessonId: 'b' })
    assert.equal(r.ok, true)
    assert.equal((await s.lessons()).find((l) => l.id === 'b')?.status, 'active')
    assert.deepEqual(JSON.parse(readFileSync(path.join(home, 'skill.json'), 'utf8')).lessons, ['a', 'c'])
    // 来源教训不在了的草稿不写
    const bad = await s.call('POST', '/projects/p1/knowledge/skills', { ...d.draft, lessons: ['nope'] })
    assert.equal(bad.ok, false)
  } finally {
    s.done()
  }
})

test('写进项目 AGENTS.md：先预览，写入只改面板那一段，手写的内容不动；超上限拒绝', async () => {
  const s = await setup()
  try {
    const pv = await s.call('POST', '/projects/p1/knowledge/agents-preview', { lessonIds: ['g'] })
    assert.equal(pv.file, 'AGENTS.md')
    assert.equal(pv.before, '# 手写的约定\n\n- 不许改 main\n')
    assert.ok(pv.after.includes('<!-- lesson:g -->'))
    assert.equal(pv.over, false)
    const w = await s.call('POST', '/projects/p1/knowledge/agents', { lessonIds: ['g'] })
    assert.equal(w.ok, true, w.info)
    const text = readFileSync(path.join(s.dir, 'AGENTS.md'), 'utf8')
    assert.equal(text, pv.after)
    assert.ok(text.startsWith('# 手写的约定\n\n- 不许改 main\n'))
    assert.ok(!existsSync(path.join(s.dir, 'CLAUDE.md')), '不写 CLAUDE.md')
    assert.deepEqual((await s.lessons()).find((l) => l.id === 'g')?.promotedTo?.ref, 'AGENTS.md')

    // 塞满：超过条数上限时拒绝，文件不变
    const many = Array.from({ length: 20 }, (_, i) => `- 规则 ${i} <!-- lesson:m${i} -->`).join('\n')
    const full = text.replace('<!-- /agent-panel:knowledge -->', `${many}\n<!-- /agent-panel:knowledge -->`)
    writeFileSync(path.join(s.dir, 'AGENTS.md'), full)
    const no = await s.call('POST', '/projects/p1/knowledge/agents', { lessonIds: ['a'] })
    assert.equal(no.ok, false)
    assert.match(no.info, /超过上限/)
    assert.equal(readFileSync(path.join(s.dir, 'AGENTS.md'), 'utf8'), full)
  } finally {
    s.done()
  }
})
