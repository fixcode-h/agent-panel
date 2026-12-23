/**
 * 提示词里写不写「不合规范的搜索会被退回」和守卫真的拦不拦是同一个答案（./enabled.ts）：
 * 每种情况都装一次钩子、真的发一条 grep，和 searchGuardOn 对一遍。运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

const dir = mkdtempSync(path.join(tmpdir(), 'agent-panel-hooks-on-'))
process.env.AGENT_PANEL_DATA = dir

const { Task, ProjectInput } = await import('../../shared/schema.ts')
const { getCli } = await import('../../shared/clis.ts')
const { hookOptions } = await import('./dispatch.ts')
const { searchGuardOn } = await import('./enabled.ts')
const { setBuiltin, setCliOff, setGatewayMode, setProjectBuiltin, setTier } = await import('./store.ts')

// 网关开着时所有工具都过它，这里只看守卫自己装没装
await setGatewayMode('off')

const project = { ...ProjectInput.parse({ name: 'p', path: dir }), id: 'p1' } as never
const at = '2026-12-23T00:00:00.000Z'
const def = getCli('claude')!

/** 守卫真的拦没拦、提示词那边算的开没开 */
async function both(o: { solo?: boolean; child?: boolean; helper?: boolean } = {}) {
  const task = Task.parse({
    id: 't1',
    projectId: 'p1',
    title: 't',
    mode: 'chat',
    status: 'running',
    createdAt: at,
    updatedAt: at,
    ...(o.child ? { parentTaskId: 't0' } : {}),
  }) as never
  const agent = { id: 'a1', name: 'a', origin: '', ...(o.solo ? { parentMode: 'solo' as const } : {}) }
  const call = {
    agentId: 'a1',
    prompt: '',
    sessionKey: 'a1',
    orch: { helper: !!o.helper, coordinator: false },
  } as never
  const c = { task, project, agent, agents: [], cliId: 'claude', cwd: dir, call, mark: () => {} }
  const hooks = await hookOptions(c)
  const tool = { kind: 'shell' as const, name: 'Bash', input: { command: 'grep -rn foo src' }, path: '', paths: [] }
  const denied = hooks.hookEvents?.includes('tool.before') && (await hooks.onHook!('tool.before', { tool })).deny
  return [!!denied, await searchGuardOn({ ...c, def })]
}

test('搜索守卫开没开：装钩子的和写提示词的答案一样', async () => {
  assert.deepEqual(await both(), [true, true], '默认开着')
  assert.deepEqual(await both({ solo: true }), [false, false], '全能对话关着')
  assert.deepEqual(await both({ solo: true, child: true }), [true, true], '全能派出的子对话照常')
  assert.deepEqual(await both({ solo: true, helper: true }), [true, true], '全能派出的子任务照常')

  await setTier('minimal')
  assert.deepEqual(await both(), [true, true], '最低档也开着')
  await setProjectBuiltin('p1', 'search-spec-guard', false)
  assert.deepEqual(await both(), [false, false], '这个项目里关掉')
  await setProjectBuiltin('p1', 'search-spec-guard', null)
  await setBuiltin('search-spec-guard', false)
  assert.deepEqual(await both(), [false, false], '全局关掉')
  await setBuiltin('search-spec-guard', true)
  await setCliOff('claude', ['tool.before'])
  assert.deepEqual(await both(), [false, false], '这个 CLI 关掉了工具前')
  await setCliOff('claude', [])
})

test('装不了钩子的 CLI 算没开；压缩这类操作按对话平时的情况算，系统提示词不跟着变', async () => {
  const base = { task: {} as never, agent: {}, project }
  const orch = { helper: false } as never
  assert.equal(await searchGuardOn({ ...base, call: { orch }, def: { ...def, hooks: undefined } }), false)
  assert.equal(await searchGuardOn({ ...base, call: {}, def }), false, '没挂编排工具的不装钩子')
  assert.equal(await searchGuardOn({ ...base, call: { op: { kind: 'compact' } }, def }), true)
})
