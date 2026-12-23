/** 用户点「审查改动」时怎么审、交给对话的要求怎么写（shared/review/ask.ts）。运行：npx tsx --test shared/review/ask.test.ts */
import assert from 'node:assert/strict'
import test from 'node:test'
import { Settings, Task, type Agent } from '../schema.ts'
import { reviewAskPrompt, reviewWay } from './ask.ts'

const agent = (id: string, over: Partial<Agent> = {}) =>
  ({ id, name: id, cli: 'claude', model: '', enabled: true, canDelegate: false, ...over }) as Agent
const boss = agent('协调', { canDelegate: true })
const solo = agent('全能', { parentMode: 'solo' } as Partial<Agent>)
const coder = agent('写代码')
const reviewer = agent('评审员', { origin: 'builtin:reviewer' })
const agents = [boss, solo, coder, reviewer]
const settings = Settings.parse({})
const task = (over: Record<string, unknown> = {}) =>
  Task.parse({
    id: 't',
    title: 't',
    projectId: 'p',
    mode: 'agent',
    status: 'done',
    createdAt: '',
    updatedAt: '',
    ...over,
  })

test('怎么审：有角色的项目对话派评审；全能对话开评审子对话；直接用 CLI 的让 CLI 自己审', () => {
  const way = (over: Record<string, unknown>, list = agents) => reviewWay(task(over), list, settings)
  assert.equal(way({ agentId: boss.id }), 'subtask', '协调器')
  assert.equal(way({ agentId: coder.id, parentTaskId: 'top' }), 'subtask', '子对话')
  assert.equal(way({ agentId: coder.id }), 'subtask', '不是协调器的顶层对话')
  assert.equal(way({ agentId: solo.id }), 'child', '全能对话照旧按用户分配开子对话')
  assert.equal(way({ agentId: solo.id, parentTaskId: 'top' }), 'subtask', '全能只管顶层对话')
  assert.equal(way({ agentId: '' }), 'cli', '没有角色就是直接用 CLI')
  assert.equal(way({ agentId: 'gone' }), 'cli', '角色已经删了')
  assert.equal(way({ agentId: coder.id, projectId: '', mode: 'chat' }), 'cli', 'Chat 页派不了子任务')
  assert.equal(way({ agentId: coder.id, mode: 'workflow' }), 'cli', '工作流任务')
  assert.equal(way({ agentId: boss.id }, [boss]), 'cli', '没有评审角色可派')
  assert.equal(way({ agentId: boss.id }, [boss, { ...reviewer, enabled: false }]), 'cli', '评审被停用')
  assert.equal(way({ agentId: 'x' }, [agent('x', { cli: 'no-mcp-cli' }), reviewer]), 'cli', '接不上面板工具的 CLI')
})

test('交给对话的要求：派哪个角色、和谁比写清楚；提问关着就不提问', () => {
  const own = reviewAskPrompt(task({ askUser: true }), agents, { kind: 'own' }, true)
  assert.match(own, /agent 写「评审员」/, '用这台机器上评审角色现在的名字')
  assert.match(own, /review 里不写 base/)
  assert.match(own, /用提问工具/)
  assert.match(own, /交给原来改它的子对话/, '协调器不自己改')
  const branch = reviewAskPrompt(task({ askUser: false }), agents, { kind: 'branch', branch: 'dev' }, false)
  assert.match(branch, /base 写 "dev"/)
  assert.match(branch, /不要提问/)
  assert.doesNotMatch(branch, /用提问工具/)
  assert.match(branch, /采纳的你来改/)
  assert.doesNotMatch(branch, /review_triage/, '不是子对话就没有收尾这一说')
  assert.match(reviewAskPrompt(task(), agents, { kind: 'uncommitted' }, true), /base 写 "HEAD"/)
  const kid = reviewAskPrompt(
    task({ parentTaskId: 'top' }),
    agents,
    { kind: 'said', text: '只看登录页', rest: { kind: 'merged', base: 'c0ffee', files: ['a.ts'] } },
    false,
  )
  assert.match(kid, /照用户写的「只看登录页」.*没说范围就是.*base 写 "c0ffee"、files 写 \["a\.ts"\]/)
  assert.match(kid, /submit_merge 的 review_triage 照用户定的写/, '子对话的这次评审收尾时算数')
})
