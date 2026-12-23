/** 面板工具连着没调成时写的提示和插话（server/exec/panel-fault.ts）。算不算故障、第几次见 tool-failures.test.ts、tool-after-hints.test.ts */
import assert from 'node:assert/strict'
import test from 'node:test'
import type { Task, ToolUse } from '../../shared/schema.ts'
import { denyAdvice } from './deny-advice.ts'
import { createFaultWatch } from './panel-fault.ts'

const REJECTED = 'user rejected MCP tool call'
const bad = (output: string): ToolUse => ({
  kind: 'other',
  name: 'MCP',
  label: 'panel · find',
  detail: '',
  failed: true,
  output,
})

function run(id: string, steer: (text: string) => Promise<boolean>) {
  const task = { id, messages: [], grants: { rules: [] } } as unknown as Task
  const stop = new AbortController()
  const st = {
    cur: { id: 'm' } as Task['messages'][number] | undefined,
    control: { steer, interrupt: () => false },
    finished: false,
  }
  const watch = createFaultWatch({
    ctx: { newId: () => 'n1', changed: () => {}, signal: stop.signal },
    task,
    st,
    step: '',
    agentId: 'a',
  })
  return { task, st, stop, watch }
}

test('第 3 次写一条带报错原文的提示、之后的输出另起一条；提醒不到 Agent 时照实说', async () => {
  const told: string[] = []
  const a = run('pf-1', async (x) => told.push(x) > 0)
  for (let i = 0; i < 4; i++) a.watch(bad('The operation timed out.'))
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(a.task.messages.length, 1)
  assert.equal(a.task.messages[0].role, 'system')
  assert.match(a.task.messages[0].alert!.detail, /find\nThe operation timed out/)
  assert.match(a.task.messages[0].text, /已让 Agent 别再重试/)
  assert.equal(a.st.cur, undefined)
  assert.equal(told.length, 1)

  // 没有插话通道的 CLI、这一轮刚好结束：不能说已经提醒过
  const b = run('pf-2', async () => false)
  for (let i = 0; i < 3; i++) b.watch(bad('The operation timed out.'))
  await new Promise((r) => setTimeout(r, 0))
  assert.match(b.task.messages[0].text, /没能提醒到 Agent/)
})

test('用户自己拒绝的、点了停止之后断开的，不说成面板的问题', () => {
  const a = run('pf-3', async () => true)
  const req = { kind: 'tool' as const, title: '使用工具：mcp__panel__find' }
  denyAdvice(a.task, req, { allow: false })
  for (let i = 0; i < 4; i++) a.watch(bad(REJECTED))
  assert.equal(a.task.messages.length, 0)
  // 后来允许了：之后再被拒就不是用户拒的
  denyAdvice(a.task, req, { allow: true })
  for (let i = 0; i < 3; i++) a.watch(bad(REJECTED))
  assert.equal(a.task.messages.length, 1)

  // 勾着「本对话不再询问」拒绝的存了盘，重启后（内存里的次数没了）也认得出
  const b = run('pf-4', async () => true)
  b.task.grants!.rules.push({ rule: 'ask:x', at: '', denied: true, label: '使用工具：mcp__panel__find' })
  for (let i = 0; i < 4; i++) b.watch(bad(REJECTED))
  assert.equal(b.task.messages.length, 0)

  const c = run('pf-5', async () => true)
  c.stop.abort()
  for (let i = 0; i < 4; i++) c.watch(bad('MCP error -32000: Connection closed'))
  assert.equal(c.task.messages.length, 0)
})
