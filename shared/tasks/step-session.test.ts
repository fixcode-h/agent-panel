/**
 * 工作流节点、子任务换了 CLI 或供应商以后，原来的会话还接不接。运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { stepSessionChanged } from './step-session.ts'

const at = (cli: string, api: string) => ({ cli, api })

test('节点续接会话：换了 CLI 或供应商就不接；没换、升级前没记的照旧接', () => {
  const task = { sessions: { n1: 's1', old: 's0' }, steps: [{ id: 'n1', usage: at('claude', 'ds') }, { id: 'old' }] }
  assert.equal(stepSessionChanged(task, 'n1', at('claude', 'ds'), 'sameApi'), false)
  assert.equal(stepSessionChanged(task, 'n1', at('claude', 'kimi'), 'sameApi'), true)
  assert.equal(stepSessionChanged(task, 'n1', at('pi', 'ds'), true), true)
  assert.equal(stepSessionChanged(task, 'old', at('codex', 'oa'), 'sameApi'), false)
  assert.equal(stepSessionChanged(task, 'none', at('codex', 'oa'), 'sameApi'), false)
})

test('借来的会话：返工接上一轮的、子任务接前一个的，按最近用过它的那条看', () => {
  const steps = [
    { id: 'n1/body', usage: at('claude', 'ds') },
    { id: 'n1/body.2' },
    { id: 'h1', usage: at('claude', 'ds') },
    { id: 'h2', session: 'h1', usage: at('claude', 'kimi') },
    { id: 'h3', session: 'h1' },
  ]
  const task = { sessions: { 'n1/body': 's1', 'n1/body.2': 's1', h1: 's2' }, steps }
  assert.equal(stepSessionChanged(task, 'n1/body.2', at('claude', 'kimi'), 'sameApi'), true)
  // h2 已经换到 kimi 重开过会话，h3 接着它做不算又换了
  assert.equal(stepSessionChanged(task, 'h1', at('claude', 'kimi'), 'sameApi'), false)
})
