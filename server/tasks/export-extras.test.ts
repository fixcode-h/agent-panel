/**
 * 导出包附带的排查信息：运行环境、对话日志末尾、没跑完的工具调用。
 * 运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Task } from '../../shared/schema.ts'
import { exportEnv, exportLogs, exportPending } from './export-extras.ts'
import { setTaskLogPath } from './log.ts'

test('导出带上用到的 CLI 和各对话的日志末尾，密钥去掉，没有日志的对话不占位', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'export-extras-'))
  try {
    const at = '2026-12-18T10:00:00.000Z'
    const mk = (over: Record<string, unknown>) =>
      Task.parse({ projectId: 'p', mode: 'chat', status: 'done', createdAt: at, updatedAt: at, ...over })
    const root = mk({ id: 'r', title: '父', cli: 'codex' })
    const kid = mk({ id: 'k', title: '子', cli: 'claude', parentTaskId: 'r' })
    const none = mk({ id: 'n', title: '没日志', parentTaskId: 'r' })
    writeFileSync(join(dir, 'r.log'), '2026-12-18 10:00:00.000 [收到消息] text=hi token=abcdef123456\n')
    writeFileSync(join(dir, 'k.log'), `${'x'.repeat(70_000)}\n2026-12-18 10:00:01.000 [停止] by=user\n`)
    setTaskLogPath((id) => (id === 'n' ? undefined : join(dir, `${id}.log`)))
    assert.deepEqual(Object.keys(exportEnv([root, kid, none]).clis).sort(), ['claude', 'codex'])
    const logs = await exportLogs(root, [kid, root, none])
    assert.deepEqual(
      logs.map((x) => x.task),
      ['', 'k'],
    )
    assert.ok(!logs[0].text.includes('abcdef123456'))
    // 超长的只留末尾，并且从整行开始
    assert.equal(logs[1].text, '2026-12-18 10:00:01.000 [停止] by=user\n')
  } finally {
    setTaskLogPath(() => undefined)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('导出列出还没跑完的工具调用：哪个对话、什么操作、跑了多久；跑完的不列，密钥去掉', () => {
  const at = '2026-12-18T10:00:00.000Z'
  const mk = (over: Record<string, unknown>) =>
    Task.parse({ projectId: 'p', mode: 'chat', status: 'running', createdAt: at, updatedAt: at, ...over })
  const msg = (tools: unknown[]) => ({ id: 'm', role: 'agent', content: '', at, tools })
  const root = mk({
    id: 'r',
    title: '父',
    messages: [
      msg([
        { kind: 'run', label: 'npm test', ms: 1200 },
        {
          kind: 'run',
          label: 'curl -H "Authorization: Bearer abcdef1234567890abcd" x',
          running: true,
          startedAt: 1000,
        },
      ]),
    ],
  })
  const kid = mk({
    id: 'k',
    title: '子',
    parentTaskId: 'r',
    messages: [msg([{ kind: 'agent', label: '查资料', running: true }])],
  })
  const pending = exportPending(root, [kid, root], 61_000)
  assert.deepEqual(
    pending.map((x) => [x.task, x.kind, x.forMs]),
    [
      ['', 'run', 60_000],
      ['k', 'agent', undefined],
    ],
  )
  assert.ok(!pending[0].label.includes('abcdef1234567890abcd'))
})
