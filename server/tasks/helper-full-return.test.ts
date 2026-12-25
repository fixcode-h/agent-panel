/**
 * 对话派的子任务自动交回：不限字数（用户 2026-12-25：「子任务交回不要限制字数」）。
 * 总结、原文、失败原因都给全文，几个一起交回也不按个数分份额。
 * 运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { runEngineTurn } from '../../shared/engine/index.ts'
import type { AgentResult } from '../../shared/engine/host.ts'
import { setLang } from '../../shared/i18n.ts'
import { AgentInput, type Task } from '../../shared/schema.ts'
import { newTask } from '../../shared/task.ts'

setLang('zh')

const agents = [{ ...AgentInput.parse({ name: '开发' }), id: 'w', createdAt: '', updatedAt: '' }]
const long = (what: string, n: number) => `${what}开头\n${'查到一处调用。'.repeat(n)}\n${what}结尾`

test('一批子任务自动交回：每个的总结、原文、失败原因都是全文', async () => {
  const task = {
    ...newTask({ projectId: 'p', mode: 'chat', prompt: '查一下', agentId: 'w' } as never, undefined, '', 'chat'),
    id: 'chat',
  } as Task
  const saved: string[] = []
  let back = ''
  let n = 0
  await runEngineTurn({
    task,
    agents,
    workflows: [],
    prompt: '查一下',
    signal: new AbortController().signal,
    changed: () => {},
    newId: () => `id${++n}`,
    saveHandoff: async (step, text) => {
      saved.push(`${step.id} ${text.length}`)
      return '/tmp/x.md'
    },
    runAgent: async (call): Promise<AgentResult> => {
      const title = call.step?.slot === 'sub' ? call.step.title : ''
      if (title === '坏的') return { ok: false, error: long('报错', 200) }
      if (title) {
        call.orch?.submitResult?.({ state: 'done', summary: long(`${title}总结`, 600), left: '' })
        // 边查边说的几十条不交，报告全文交
        return { ok: true, text: `先看看代码\n\n${long(title, 1500)}`, report: long(title, 1500) }
      }
      call.orch!.spawn(['甲', '乙', '丙', '丁', '坏的'].map((x) => ({ title: x, instructions: '查' })))
      back = (await call.orch!.helperBatch()!).take()
      return { ok: true, text: '好' }
    },
  })
  for (const x of ['甲', '乙', '丙', '丁']) {
    assert.ok(back.includes(long(`${x}总结`, 600)), `${x} 的总结是全文`)
    assert.ok(back.includes(long(x, 1500)), `${x} 的原文是全文`)
  }
  assert.ok(back.includes(long('报错', 200)))
  assert.doesNotMatch(back, /先看看代码|只附了开头/)
  assert.deepEqual(saved, [])
})
