/**
 * 给面板外的 Agent 用的 project_build（ADR 0114）：从对外入口一路走到真的后台命令。
 * 里外排同一个队、取消真的停掉进程、不该编的不编。编译换成一个 node 小脚本。运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import type { Project, Task } from '../../../shared/schema.ts'
import type { TasksScope } from '../../tasks/scope.ts'
import type { McpResult } from '../../plugins/sdk.ts'

const data = mkdtempSync(path.join(tmpdir(), 'ap-outside-build-'))
process.on('exit', () => rmSync(data, { recursive: true, force: true }))
process.env.AGENT_PANEL_DATA = data
const { createBackground } = await import('../../background.ts')
const { fireEnd } = await import('../../bg/end-hooks.ts')
const { parentRequestBuild } = await import('../../tasks/merge/build.ts')
const { SESSION_HEADER, CWD_HEADER } = await import('../../../shared/external/protocol.ts')
const { TestStep } = await import('../../../shared/schema.ts')
const { createOutsideCalls } = await import('../call.ts')
const { setExternalDeps } = await import('../deps.ts')
const { newJobBox } = await import('../jobs.ts')
const { panelSource } = await import('./panel.ts')

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms))
async function until(what: string, ok: () => boolean) {
  for (let i = 0; i < 500; i++) {
    if (ok()) return
    await tick()
  }
  assert.fail(`等不到：${what}`)
}
const text = (r: McpResult) => r.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n')
const idIn = (r: McpResult) => /x_[0-9a-f]+/.exec(text(r))?.[0] ?? ''

/** 断言没过时假编译还等着放行：不停掉的话测试进程一直退不出来 */
const ends: (() => Promise<void>)[] = []
after(() => Promise.all(ends.map((f) => f())))

/** 假编译：开始时在 log 里记一行，等到有人放行才结束，等的时候一直在 beat 里记；同一个目录里已经有一个在编就记「撞上了」 */
const SCRIPT = `
import { appendFileSync, existsSync, rmSync, writeFileSync } from 'node:fs'
if (existsSync('busy')) appendFileSync('log', 'clash\\n')
writeFileSync('busy', '')
appendFileSync('log', 'start\\n')
const timer = setInterval(() => {
  appendFileSync('beat', '.')
  if (!existsSync('go')) return
  clearInterval(timer)
  rmSync('busy')
  if (!existsSync('bad')) return
  console.log("Move.cpp(3): error C2065: 'Speed': undeclared identifier")
  process.exitCode = 6
}, 20)
`

function rig(name: string, steps: object[]) {
  const dir = path.join(data, name)
  mkdirSync(dir)
  writeFileSync(path.join(dir, 'build.mjs'), SCRIPT)
  const testSteps = steps.map((s, i) => TestStep.parse({ id: `s${i}`, command: 'node build.mjs', merge: true, ...s }))
  const project = { id: name, name, path: dir, testSteps, wslDistro: '' } as unknown as Project
  const bg = createBackground(() => {}, { onSettle: fireEnd, logDir: path.join(data, 'logs') })
  ends.push(async () => {
    await Promise.all(bg.active().map((j) => bg.stop(j.taskId)))
  })
  setExternalDeps({
    projects: async () => [project],
    agents: async () => [],
    version: '',
    background: bg,
    taskTitle: async (id) => (id === 'conv' ? '改角色移动' : undefined),
  })
  const call = createOutsideCalls({
    box: newJobBox(),
    capMs: 400,
    level: () => 'allow',
    toolsFor: async (c) => {
      const r = await panelSource.tools({ ...c, checked: new Set(['tool:panel.build']) })
      return { tools: r.tools, blocked: r.blocked ?? {} }
    },
  })
  const go = (tool: string, args: Record<string, unknown> = {}, o: { session?: string; cwd?: string } = {}) =>
    call(tool, args, {
      client: { id: 'codex', name: 'Codex' },
      callId: '1',
      signal: new AbortController().signal,
      headers: { [SESSION_HEADER]: o.session ?? 'aaa111', [CWD_HEADER]: encodeURIComponent(o.cwd ?? dir) },
      meta: {},
      progress: () => {},
    })
  const read = (f: string) => (existsSync(path.join(dir, f)) ? readFileSync(path.join(dir, f), 'utf8').trim() : '')
  const log = () => read('log')
  const put = (f: string) => writeFileSync(path.join(dir, f), '')
  /** 接着等到有结果 */
  const wait = async (id: string, session?: string) => {
    for (;;) {
      const r = await go('panel_job', { id }, { session })
      if (!/还在做/.test(text(r))) return r
    }
  }
  return { dir, project, bg, go, wait, read, log, put }
}

test('外面的编译和面板对话的 request_build 排同一个队：互相说得清前面是谁，一次只跑一个，没通过带错误行和日志', async () => {
  const x = rig('queue', [{ name: '编译' }])
  x.put('bad')
  const first = await x.go('project_build')
  assert.match(text(first), /还在做（.*正在编译「编译」）/)

  const said = await parentRequestBuild(
    {
      store: { list: async () => [], get: async () => null },
      live: new Map(),
      background: x.bg,
      taskDir: async () => x.dir,
    } as unknown as TasksScope,
    { id: 'conv', title: '改角色移动' } as Task,
    x.project,
    '编 Move.cpp',
  )
  assert.match(said.info, /现在被.*Codex.*aaa111.*占着，你排在后面。/)

  const third = await x.go('project_build', {}, { session: 'bbb222' })
  assert.match(text(third), /在排队，前面.*aaa111.*、「改角色移动」的编译没跑完/)
  await tick(200)
  assert.equal(x.log().split('\n').length, 1, '前一个没编完，后面的不开始')

  x.put('go')
  const r = await x.wait(idIn(first))
  assert.equal(r.isError, true)
  assert.match(text(r), /编译没通过：「编译」（退出码 6/)
  assert.match(text(r), /error C2065: 'Speed'/)
  assert.doesNotMatch(text(r), /面板的 find/, '外面没有这个工具')
  const file = /完整日志：(.+?\.log)/.exec(text(r))?.[1]
  assert.match(readFileSync(file!, 'utf8'), /error C2065/)
  await x.wait(idIn(third), 'bbb222')
  assert.equal(x.log().split('\n').length, 3)
  assert.doesNotMatch(x.log(), /clash/)
})

test('取消编号：正在编的进程真的没了，排在后面的那一步也不跑', async () => {
  const x = rig('cancel', [{ name: '编译' }, { name: '编译工具', id: 'tools' }])
  const id = idIn(await x.go('project_build'))
  await until('开始编', () => !!x.read('beat'))
  const r = await x.go('panel_job', { id, action: 'cancel' })
  assert.match(text(r), /已经取消，停下来了/)
  assert.deepEqual(x.bg.active(), [])
  // 说停下来了就是真的停了：进程不再动，后面那一步也没开始
  const beat = x.read('beat')
  await tick(300)
  assert.equal(x.read('beat'), beat)
  assert.equal(x.log(), 'start')
})

test('不该编的说清楚、不排队：没配编译步骤、只改了 Lua、会话在项目里的另一个 worktree', async () => {
  assert.match(text(await rig('none', []).go('project_build')), /没有编译步骤/)

  const x = rig('skip', [{ name: '编译', appliesTo: ['Source/**/*.cpp'], scope: 'changed' }])
  const git = (...a: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: x.dir, stdio: 'ignore' })
  git('init')
  git('add', '.')
  git('commit', '-m', 'x')
  git('worktree', 'add', '.claude/worktrees/a')
  const lua = await x.go('project_build', { files: ['Script/a.lua'] })
  assert.match(text(lua), /不用编译/)
  assert.equal(lua.isError, undefined)
  const there = await x.go('project_build', {}, { cwd: path.join(x.dir, '.claude/worktrees/a') })
  assert.match(text(there), /另一个 worktree[\s\S]*node build\.mjs/)
  assert.equal(x.log(), '')

  // 相对会话目录写的、已经删掉的也认得出
  x.put('go')
  mkdirSync(path.join(x.dir, 'Source/Game'), { recursive: true })
  const ok = await x.go('project_build', { files: ['Gone.cpp'] }, { cwd: path.join(x.dir, 'Source/Game') })
  assert.match(text(idIn(ok) ? await x.wait(idIn(ok)) : ok), /编译通过：「编译」/)
})
