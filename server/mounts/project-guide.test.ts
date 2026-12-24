/**
 * 项目 AGENTS.md 的指路（ADR 0115）：写进用户的文件、会提交给整个组。改过的先问，读不通、有冲突的不写，
 * 提醒读不到它的 Agent。文件里逐字还原的部分在 shared/mounts/guide-block.test.ts
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { Project } from '../../shared/schema.ts'

const tmp = mkdtempSync(path.join(os.tmpdir(), 'ap-guide-'))
process.on('exit', () => rmSync(tmp, { recursive: true, force: true }))
process.env.AGENT_PANEL_DATA = path.join(tmp, 'data')

const { setLang } = await import('../../shared/i18n.ts')
const { initProjectData } = await import('../project-data/index.ts')
const { projectGuide, setProjectGuide } = await import('./project-guide.ts')
setLang('zh')

const put = (root: string, f: string, text: string | Buffer) => {
  mkdirSync(path.dirname(path.join(root, f)), { recursive: true })
  writeFileSync(path.join(root, f), text)
}
/** 一个新的项目目录，放好这些文件 */
function project(id: string, files: Record<string, string | Buffer> = {}) {
  const root = path.join(tmp, id)
  mkdirSync(path.join(root, '.git'), { recursive: true })
  for (const [f, text] of Object.entries(files)) put(root, f, text)
  initProjectData({
    getProject: async (x) => (x === id ? ({ id, path: root } as Project) : undefined),
    docRoot: async () => undefined,
  })
  return { root, doc: path.join(root, 'AGENTS.md') }
}
const GAME = { 'Game/Game.uproject': '{}', 'Game/Content/Script/main.lua': '' }

test('按项目写哪几行；写上、撤掉还原；改过的先问；没什么可指的不写', async () => {
  const { root, doc } = project('ue', { ...GAME, 'AGENTS.md': '# 约定\n' })
  const before = await projectGuide('ue')
  assert.equal(before.state, 'none')
  assert.match(before.text, /search_symbols[\s\S]*lua_code[\s\S]*project_build[\s\S]*ue_gametest/)
  assert.doesNotMatch(before.text, /p4 edit/, '归 Git 管的不提 P4')
  assert.ok(!before.text.includes(root))
  assert.equal((await setProjectGuide('ue', true)).state, 'ours')
  const on = readFileSync(doc, 'utf8')
  put(root, 'AGENTS.md', on.replace('`lua_code`', '`lua_code2`'))
  assert.equal((await projectGuide('ue')).state, 'changed')
  for (const v of [true, false]) await assert.rejects(setProjectGuide('ue', v), /被改过/)
  assert.equal((await setProjectGuide('ue', true, { force: true })).state, 'ours')
  assert.equal(readFileSync(doc, 'utf8'), on)
  await setProjectGuide('ue', false)
  assert.equal(readFileSync(doc, 'utf8'), '# 约定\n')

  const plain = project('web', { 'src/a.ts': '', 'Saved/x.lua': '' })
  assert.equal((await projectGuide('web')).text, '')
  await assert.rejects(setProjectGuide('web', true), /没有要指路的/)
  assert.ok(!existsSync(plain.doc))
})

test('读不通、有合并冲突的不写；面板新建的文件撤掉时一起删', async () => {
  const conflict = '<<<<<<< HEAD\na\n=======\nb\n>>>>>>> dev\n'
  for (const [id, was, why] of [
    ['gbk', Buffer.from([0xd4, 0xbc, 0xb6, 0xa8, 0x0a]), /读不通/],
    ['conflict', Buffer.from(conflict), /合并冲突/],
  ] as const) {
    const { doc } = project(id, { ...GAME, 'AGENTS.md': was })
    await assert.rejects(setProjectGuide(id, true), why)
    assert.deepEqual(readFileSync(doc), was)
  }
  const { doc } = project('fresh', GAME)
  await setProjectGuide('fresh', true)
  assert.ok(existsSync(doc))
  await setProjectGuide('fresh', false)
  assert.ok(!existsSync(doc))
})

test('读不到这一段的 Agent 要提醒：CLAUDE.md 没导入、有 AGENTS.override.md', async () => {
  const { root } = project('note', { ...GAME, 'CLAUDE.md': '见 AGENTS.md\n' })
  assert.match((await projectGuide('note')).note ?? '', /@AGENTS\.md/)
  put(root, 'CLAUDE.md', '@AGENTS.md\n')
  assert.equal((await projectGuide('note')).note, undefined)
  put(root, 'AGENTS.override.md', '只看我\n')
  assert.match((await projectGuide('note')).note ?? '', /AGENTS\.override\.md/)
})
