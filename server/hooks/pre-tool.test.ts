import assert from 'node:assert/strict'
import test from 'node:test'
import { runPreTool, type PreToolStage } from './pre-tool.ts'

const facts = {} as never

test('第一个拒绝的说了算，后面的阶段不再跑', async () => {
  const ran: string[] = []
  const stages: PreToolStage[] = [
    { id: 'a', run: () => void ran.push('a') },
    { id: 'b', run: () => (ran.push('b'), { deny: '不行' }) },
    { id: 'c', run: () => void ran.push('c') },
  ]
  assert.deepEqual(await runPreTool(stages, facts), { deny: true, reason: '不行', by: 'b' })
  assert.deepEqual(ran, ['a', 'b'])
})

test('说明按 rank 排，同 rank 按登记顺序', async () => {
  const stages: PreToolStage[] = [
    { id: 'x', run: () => ({ context: '三', rank: 30 }) },
    { id: 'y', run: () => ({ context: '一', rank: 10 }) },
    { id: 'z', run: () => ({ context: '' }) },
    { id: 'w', run: async () => ({ context: '二', rank: 10 }) },
  ]
  assert.deepEqual(await runPreTool(stages, facts), { context: '一\n\n二\n\n三' })
})

test('都不表态时返回空', async () => {
  assert.deepEqual(await runPreTool([{ id: 'n', run: () => {} }], facts), {})
})
