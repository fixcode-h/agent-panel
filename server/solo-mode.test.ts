import assert from 'node:assert/strict'
import test from 'node:test'
import { AgentInput, type Agent, type Task } from '../shared/schema.ts'
import { newTask } from '../shared/task.ts'
import { runEngineTurn } from '../shared/engine/index.ts'
import type { AgentCall, EngineHost } from '../shared/engine/host.ts'
import { childReviewRequired, parentModeOf, userAssigned } from '../shared/parent-modes/index.ts'
import { builtinPrompt } from '../shared/commands.ts'
import { SOLO_AGENTS, SOLO_KEY } from '../shared/builtin/solo-agents.ts'

/**
 * 「全能」主对话（shared/parent-modes 的 solo，用户 2026-11-29 定）：父对话什么都自己做、不开工作流、不派面板子任务，
 * 子对话只在用户分配时开（/impl、/review、/sub，或用户在放行卡上同意）
 */
const agent = (id: string, name: string, extra: Partial<Agent> = {}): Agent => ({
  ...AgentInput.parse({ name }),
  id,
  createdAt: '',
  updatedAt: '',
  ...extra,
})

function soloHost(prompt: string, runAgent: EngineHost['runAgent'], gateDeny?: EngineHost['gateDeny']) {
  const task = {
    ...newTask({ projectId: 'p', mode: 'chat', agentId: 's', prompt } as never, undefined, '', 'p1'),
    id: 'p1',
  } as Task
  const made: string[] = []
  const h: EngineHost = {
    task,
    agents: [agent('s', '全能', { canDelegate: true, canPlan: true, parentMode: 'solo' })],
    workflows: [],
    prompt,
    changed: () => {},
    newId: () => 'x',
    runAgent,
    gateDeny,
    listConversations: async () => [],
    createConversation: async ({ title }) => {
      made.push(title)
      return { ok: true, id: 'c1', title, info: '已新建' }
    },
  }
  return { h, made }
}

test('父对话模式：旧角色按协调器；分配命令只认用户原话开头的 /impl /review /sub', () => {
  assert.equal(parentModeOf({}).key, 'coordinate')
  assert.equal(parentModeOf({ parentMode: '不认识' }).key, 'coordinate')
  assert.equal(parentModeOf({ parentMode: 'solo' }).editFiles, 'all')
  assert.equal(childReviewRequired({}), true)
  assert.equal(childReviewRequired({ parentMode: 'solo' }), false)
  for (const p of ['/impl docs/a.md', ' /review', '/sub 查一下']) assert.ok(userAssigned(p), p)
  for (const p of ['帮我 /impl 一下', '/fix 登录', '开个子对话去做', '']) assert.ok(!userAssigned(p), p)
  // 分配命令展开后带「用户分配」一节，模型按它开子对话
  assert.match(builtinPrompt('impl', 'docs/a.md 先做第一期'), /## 用户分配[\s\S]*docs\/a\.md 先做第一期/)
})

test('全能对话：提示里是全能定位、没有统筹的规矩，不派面板子任务也没有工作流', async () => {
  const calls: AgentCall[] = []
  const { h } = soloHost('改一下登录页', async (call) => {
    calls.push(call)
    return { ok: true, text: '改好了。' }
  })
  await runEngineTurn(h)
  const call = calls[0]
  assert.match(call.prompt, /你的定位：全能主对话/)
  assert.doesNotMatch(call.prompt, /父对话只统筹，不动手/)
  assert.equal(call.orch?.coordinator, true)
  assert.equal(call.orch?.canSpawn, false)
  assert.equal(call.orch?.planning, false)
  // Codex 默认关着自带的子 Agent（codex.json 的 noBuiltinAgents）：只能说「有就用」，写死了是叫它用没有的工具
  const role = SOLO_AGENTS.find((a) => a.key === SOLO_KEY)!.agent.instructions
  for (const s of [call.prompt, role]) assert.match(s, /有自带的子代理[^\n]*没有就自己查/)
})

test('全能对话：用户没分配时模型自己开子对话被拦下，走放行卡；分配命令或放行过才开', async () => {
  const infos: string[] = []
  const run = async (call: AgentCall) => {
    const r = await call.orch!.createConversation('落实登录', '按 docs/login.md 实现')
    infos.push(r.info)
    return { ok: true as const, text: '好' }
  }
  const denied = soloHost('把登录做了', run, (_g, _n, _t, reason) => `${reason}（可请用户放行）`)
  await runEngineTurn(denied.h)
  assert.deepEqual(denied.made, [])
  assert.match(infos[0], /只在用户分配时开[\s\S]*可请用户放行/)

  const assigned = soloHost('/impl docs/login.md', run, () => '不该问')
  await runEngineTurn(assigned.h)
  assert.deepEqual(assigned.made, ['落实登录'])

  // 用户在放行卡上同意过：gateDeny 返回空串，照常开
  const granted = soloHost('交给子对话吧', run, () => '')
  await runEngineTurn(granted.h)
  assert.deepEqual(granted.made, ['落实登录'])
})
