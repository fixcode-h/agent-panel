import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sessionChanged } from '../../shared/task.ts'
import { getCli } from '../../shared/clis.ts'
import type { TaskMessage } from '../../shared/schema.ts'

const msg = (run?: TaskMessage['run']): TaskMessage => ({
  id: 'm',
  role: 'agent',
  agentId: '',
  step: '',
  text: '',
  tools: [],
  at: '',
  ...(run ? { run } : {}),
})

test('会话：换了 CLI 必须开新会话', () => {
  assert.equal(sessionChanged({ sessionCli: 'codex', messages: [] }, 'claude', 'x'), true)
  assert.equal(sessionChanged({ sessionCli: 'codex', messages: [] }, 'codex', 'x'), false)
})

test('会话：会话里不能换模型的 CLI，换了模型开新会话', () => {
  const codex = [msg({ cli: 'codex', model: 'gpt-6-astra', effort: '' })]
  assert.equal(sessionChanged({ sessionCli: 'codex', messages: codex }, 'codex', 'deepseek'), true)
  const claude = [msg({ cli: 'claude', model: 'sonnet', effort: '' })]
  assert.equal(sessionChanged({ sessionCli: 'claude', messages: claude }, 'claude', 'other'), true)
})

test('会话：不支持中途换强度的 CLI，换了强度也开新会话', () => {
  const messages = [msg({ cli: 'commandcode', model: 'fake/pro', effort: 'high' })]
  assert.equal(sessionChanged({ sessionCli: 'commandcode', messages }, 'commandcode', 'fake/pro', 'low', true), true)
  assert.equal(sessionChanged({ sessionCli: 'commandcode', messages }, 'commandcode', 'fake/pro', 'low', false), false)
})

test('会话：会话里能换模型的 CLI（Pi），换了模型仍然续接', () => {
  const messages = [msg({ cli: 'pi', model: 'anthropic/claude-sonnet-4-6', effort: 'high' })]
  assert.equal(sessionChanged({ sessionCli: 'pi', messages }, 'pi', 'openai/gpt-5.5', 'high', false, true), false)
  assert.equal(sessionChanged({ sessionCli: 'pi', messages }, 'pi', 'openai/gpt-5.5', 'high', false, false), true)
})

test('会话：Claude Code、Codex 换模型，只有还走同一个接口才续接', () => {
  for (const id of ['claude', 'codex']) assert.equal(getCli(id)?.modelSwitch, 'sameApi')
  const changed = (last: string | undefined, now: string, model = 'b') =>
    sessionChanged(
      { sessionCli: 'claude', messages: [msg({ cli: 'claude', model: 'a', effort: '', api: last })] },
      'claude',
      model,
      '',
      false,
      'sameApi',
      now,
    )
  assert.equal(changed('api-1', 'api-1'), false)
  assert.equal(changed('', ''), false, '账号登录算同一家')
  assert.equal(changed('api-1', 'api-2'), true)
  assert.equal(changed('', 'api-1'), true)
  assert.equal(changed(undefined, 'api-1'), true, '旧记录不知道走的哪个接口，不冒险')
  assert.equal(changed('api-1', 'api-2', 'a'), false, '只换接口、模型没变：照旧续接')
})

test('会话：模型和强度没变、或者最后一条回复是别的 CLI 的，不用重开', () => {
  const same = [msg({ cli: 'codex', model: 'gpt-6-astra', effort: 'high' })]
  assert.equal(sessionChanged({ sessionCli: 'codex', messages: same }, 'codex', 'gpt-6-astra', 'high', true), false)

  const other = [msg({ cli: 'claude', model: 'opus', effort: '' })]
  assert.equal(sessionChanged({ sessionCli: 'codex', messages: other }, 'codex', 'deepseek'), false)
  assert.equal(sessionChanged({ messages: [] }, 'codex', 'deepseek'), false)
})
