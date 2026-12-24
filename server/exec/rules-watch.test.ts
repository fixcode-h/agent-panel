/**
 * 停在等下一句的 CLI 进程（保活）带的还是启动时的规则：用户等着的时候改了角色、全局说明，或者下一句点名了它没带的技能，
 * 交消息之前要认出来、让它退出重开；没变时照常交给它，不多等、不误判。
 * 运行：npx tsx --test server/exec/rules-watch.test.ts
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Agent as AgentT, TaskMessage } from '../../shared/schema.ts'

const home = mkdtempSync(path.join(tmpdir(), 'rules-watch-'))
process.env.AGENT_PANEL_DATA = path.join(home, 'data')
process.env.HOME = home
process.env.USERPROFILE = home
for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'PI_CODING_AGENT_DIR']) delete process.env[k]
after(() => rmSync(home, { recursive: true, force: true }))

const { Agent, Task } = await import('../../shared/schema.ts')
const { getCli } = await import('../../shared/clis.ts')
const { getSettings } = await import('../settings.ts')
const { NO_SKILLS } = await import('../skills/run-skills.ts')
const { dataPath, writeJsonAtomic } = await import('../store.ts')
const { addWaiter, removeWaiter } = await import('./waiters.ts')
const { deliverWait, recheckWait } = await import('./steering.ts')
const { watchRules, withRules } = await import('./rules-watch.ts')

const at = '2026-12-01T00:00:00.000Z'
const settings = await getSettings()
const agent = (instructions: string, over = {}) =>
  Agent.parse({ id: 'a1', name: '开发', cli: 'claude', instructions, createdAt: at, updatedAt: at, ...over })
const msg = (text: string, over = {}): TaskMessage =>
  ({ id: 'm', role: 'user', agentId: '', step: '', text, tools: [], at, ...over }) as TaskMessage

/** 一个停在等下一句的进程；agents 是现在存着的角色 */
function waiting(o: { agents?: () => Promise<AgentT[]>; carried?: string[] } = {}) {
  const task = Task.parse({
    id: `t${Math.random()}`,
    projectId: 'p1',
    title: '示例',
    mode: 'chat',
    status: 'running',
    agentId: 'a1',
    createdAt: at,
    updatedAt: at,
  })
  const rules = watchRules({
    active: true,
    task,
    roleId: 'a1',
    source: { def: getCli('claude')!, task, call: {} },
    settings,
    skills: { ...NO_SKILLS, names: o.carried ?? [] },
    agents: o.agents ?? (async () => [agent('甲')]),
  })
  const current = withRules(() => true, rules)
  const got: string[] = []
  let ended = false
  const w = {
    deliver: (m: TaskMessage) => void got.push(m.text),
    cancel: () => void (ended = true),
    current,
    recheck: current.recheck,
  }
  addWaiter(task.id, w)
  const send = async (m: TaskMessage) => {
    await recheckWait(task, m)
    return deliverWait(task, m)
  }
  return { task, send, got, ended: () => ended, drop: () => removeWaiter(task.id, w) }
}

test('什么都没改：一句句照常交给等着的进程', async () => {
  const p = waiting()
  assert.equal(await p.send(msg('接着做')), 'ok')
  assert.equal(await p.send(msg('再改一下 server/exec/runner.ts')), 'ok')
  assert.deepEqual(p.got, ['接着做', '再改一下 server/exec/runner.ts'])
  // 没有进程在等：不用核对，调用方不等
  p.drop()
  assert.equal(recheckWait(p.task, msg('x')), undefined)
})

test('等着的时候改了角色：这个进程不再接消息，让它退出重开', async () => {
  let now = agent('甲')
  const p = waiting({ agents: async () => [now] })
  assert.equal(await p.send(msg('一')), 'ok')
  // 只换了模型、强度这类和规则无关的：不在这里判（still-current.ts 管）
  now = agent('甲', { model: 'other', description: '改了简介' })
  assert.equal(await p.send(msg('二')), 'ok')
  now = agent('乙')
  assert.equal(await p.send(msg('三')), 'stale')
  assert.deepEqual(p.got, ['一', '二'])
  assert.ok(p.ended())
})

test('等着的时候改了全局说明、称呼：同样重开', async () => {
  const doc = waiting()
  assert.equal(await doc.send(msg('一')), 'ok')
  await writeJsonAtomic(dataPath('config/deploy.json'), { agentsMd: '提交前先跑测试', clis: ['claude'] })
  assert.equal(await doc.send(msg('二')), 'stale')

  const user = waiting()
  assert.equal(await user.send(msg('一')), 'ok')
  settings.userName = '小明'
  assert.equal(await user.send(msg('二')), 'stale')
  settings.userName = ''
})

test('下一句点名了它没带的技能：重开才带得上；已经带着的、面板推的消息里提到的不算', async () => {
  const p = waiting({ carried: ['grilling'] })
  assert.equal(await p.send(msg('按技能 grilling 问我')), 'ok')
  assert.equal(await p.send(msg('后台命令输出：技能 openspec', { panel: 'background' })), 'ok')
  assert.equal(await p.send(msg('按技能 openspec 写')), 'stale')

  // 用户还打下线了的旧名字：看接替它的那个带没带
  const old = waiting({ carried: ['grilling'] })
  assert.equal(await old.send(msg('按技能 brainstorming 想三个方案')), 'ok')
  assert.equal(await old.send(msg('按 lua-architecture 写')), 'stale')
})

test('核对不了（角色读不出来、角色被删了）：照常交给它，不扣下用户的话', async () => {
  let n = 0
  const broken = waiting({
    agents: async () => {
      if (n++) throw new Error('读不出来')
      return [agent('甲')]
    },
  })
  assert.equal(await broken.send(msg('一')), 'ok')
  let gone = false
  const deleted = waiting({ agents: async () => (gone ? [] : [agent('甲')]) })
  assert.equal(await deleted.send(msg('一')), 'ok')
  gone = true
  assert.equal(await deleted.send(msg('二')), 'ok')
})

test('几条消息同时到：核对有快有慢，仍按先来后到交', async () => {
  let n = 0
  const p = waiting({
    agents: async () => {
      // 第一次核对最慢
      if (n++ === 1) await new Promise((r) => setTimeout(r, 40))
      return [agent('甲')]
    },
  })
  await Promise.all([p.send(msg('一')), p.send(msg('二')), p.send(msg('三'))])
  assert.deepEqual(p.got, ['一', '二', '三'])
})
