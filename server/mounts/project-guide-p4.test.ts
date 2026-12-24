/** 项目 AGENTS.md 的指路写在真的 P4 工作区里：没签出的是只读的，先签出再写；新建的记成添加，撤掉时不留在变更列表里。没有 p4d 时跳过 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { Project } from '../../shared/schema.ts'
import { noP4, startP4Sample } from '../vcs/fixtures/real-p4.ts'

const data = mkdtempSync(path.join(tmpdir(), 'ap-guide-p4-'))
process.on('exit', () => rmSync(data, { recursive: true, force: true }))
process.env.AGENT_PANEL_DATA = data
const { initProjectData } = await import('../project-data/index.ts')
const { projectGuide, setProjectGuide } = await import('./project-guide.ts')

test(
  '先签出再写；没有 AGENTS.md 的新建并记成添加，撤掉就不留；连不上时照样写好、说清原因',
  { skip: noP4 },
  async () => {
    for (const k of Object.keys(process.env)) if (/^P4/i.test(k)) delete process.env[k]
    const { p4, me, project } = await startP4Sample()
    Object.assign(process.env, p4.env)
    initProjectData({ getProject: async (id) => ({ id, path: project }) as Project, docRoot: async () => undefined })
    try {
      assert.match((await projectGuide('g')).text, /p4 edit/)
      assert.equal((await setProjectGuide('g', true)).untracked, undefined)
      assert.deepEqual(me.opened(), { 'Game/AGENTS.md': 'add' })
      await setProjectGuide('g', false)
      assert.deepEqual([me.opened(), existsSync(me.at('Game/AGENTS.md'))], [{}, false])

      me.submit({ 'Game/AGENTS.md': '# 约定\n' })
      assert.equal((await setProjectGuide('g', true)).untracked, undefined)
      assert.deepEqual(me.opened(), { 'Game/AGENTS.md': 'edit' })
      await setProjectGuide('g', false)
      assert.equal(me.read('Game/AGENTS.md').toString(), '# 约定\n')
      await p4.down()
      const lost = await setProjectGuide('g', true)
      assert.equal(lost.state, 'ours')
      assert.match(lost.untracked ?? '', /Connect to server failed/)
    } finally {
      await p4.stop()
    }
  },
)
