/**
 * 用户在面板上改项目里的文件（文件浏览页、对话里点开的文件、排查结论的一键修改、项目设置里的 AGENTS.md / CLAUDE.md），
 * 在真的 P4 工作区里跑一遍：没签出的是只读的，直接写会报错；写成了没记进 P4，提交时就漏了。本机没有 p4d 时跳过
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, statSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { Project } from '../../shared/schema.ts'
import { DEFAULT_FILE_FORMAT } from '../../shared/schema.ts'
import { noP4, startP4Sample } from '../vcs/fixtures/real-p4.ts'

process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'team-files-'))
const { applyFixesInDir, createInDir, deleteInDir, renameInDir, writeInDir } = await import('../files.ts')
const { docsApi } = await import('../docs/index.ts')

test(
  '面板上改没签出的文件：先签出再写，新建、改名、删除也记进 P4；可执行位和软链接留着；P4 连不上时照样写好、说清原因',
  { skip: noP4 },
  async () => {
    for (const k of Object.keys(process.env)) if (/^P4/i.test(k)) delete process.env[k]
    const { p4, me, project } = await startP4Sample()
    Object.assign(process.env, p4.env)
    try {
      me.submit({
        'Game/run.sh': 'echo 1\n',
        'Game/old.txt': 'x\n',
        'Game/gone.txt': 'x\n',
        'Game/AGENTS.md': '旧约定\n',
      })
      me.must(['edit', '-t', 'text+x', me.at('Game/run.sh')])
      me.must(['submit', '-d', '可执行'])
      const fmt = DEFAULT_FILE_FORMAT
      assert.deepEqual(await writeInDir(project, 'run.sh', 'echo 2\n', fmt), { path: 'run.sh', size: 7 })
      assert.ok(statSync(me.at('Game/run.sh')).mode & 0o100, '可执行位还在')
      await createInDir(project, '', '新@1.txt', 'x', fmt)
      assert.deepEqual(await renameInDir(project, 'old.txt', 'new.txt'), { path: 'new.txt' })
      assert.deepEqual(await deleteInDir(project, 'gone.txt'), { ok: true })
      const fix = (file: string, before: string, after: string) => [{ file, before, after }]
      const [r] = await applyFixesInDir(
        project,
        fix('Source/Hero.cpp', me.read('Game/Source/Hero.cpp').toString(), 'int Hp = 9;\n'),
      )
      assert.deepEqual(r, { index: 0, file: 'Source/Hero.cpp', ok: true })

      // CLAUDE.md 链到 AGENTS.md 是常见的摆法：写的是它指的那份，链接还在
      symlinkSync('AGENTS.md', me.at('Game/CLAUDE.md'))
      const docs = docsApi({
        projects: { get: async (id) => ({ id, path: project }) as Project },
        agents: { list: async () => [] },
      })
      const put = async (content: string) =>
        (
          await docs.routes.request('/p1', { method: 'PUT', body: JSON.stringify({ path: 'CLAUDE.md', content }) })
        ).json()
      assert.deepEqual(await put('新约定\n'), { path: 'CLAUDE.md', exists: true, content: '新约定\n', bytes: 10 })
      assert.equal(me.read('Game/AGENTS.md').toString(), '新约定\n')
      assert.deepEqual(me.opened(), {
        'Game/run.sh': 'edit',
        'Game/新@1.txt': 'add',
        'Game/old.txt': 'move/delete',
        'Game/new.txt': 'move/add',
        'Game/gone.txt': 'delete',
        'Game/Source/Hero.cpp': 'edit',
        'Game/AGENTS.md': 'edit',
      })

      await p4.down()
      const lost = /Connect to server failed/
      assert.match(((await put('断线时改的\n')) as { untracked?: string }).untracked ?? '', lost)
      assert.match((await writeInDir(project, 'run.sh', 'echo 3\n', fmt)).untracked ?? '', lost)
      assert.match((await renameInDir(project, 'new.txt', 'again.txt')).untracked ?? '', lost)
      assert.match((await deleteInDir(project, 'again.txt')).untracked ?? '', lost)
      assert.deepEqual([me.read('Game/run.sh').toString(), existsSync(me.at('Game/again.txt'))], ['echo 3\n', false])
      // 没签出、也签不出来的：写不进去，两边的原因一起说。root 不受只读限制，照样写得进去
      const locked = await writeInDir(project, 'Script/main.lua', 'x\n', fmt).catch((e: Error) => e.message)
      if (process.getuid?.() !== 0) assert.match(String(locked), /EACCES.*P4 没签出来.*Connect to server failed/)
    } finally {
      await p4.stop()
    }
  },
)
