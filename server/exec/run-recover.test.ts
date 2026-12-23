/**
 * 留着的进程、提前启动的进程处理后来等到的那句话时失败：自动重跑要按那一句来。
 * 启动时的提示里没有它，照原样重跑答的是进程启动时那一句；提前启动的更糟，新进程又停下等消息，这一句再也没人答。
 * 运行：npx tsx --test server/exec/run-recover.test.ts
 */
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { AgentCall } from '../../shared/engine/host.ts'
import type { RecoverDeps } from './run-recover.ts'

process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'agent-panel-recover-'))
const { freshRetry, recoverFailure } = await import('./run-recover.ts')
const { getCli } = await import('../../shared/clis.ts')
const { Task, TaskData } = await import('../../shared/schema.ts')

const at = '2026-01-01T00:00:00.000Z'

/** 失败一次，返回重跑时用的那份调用；没重跑返回 undefined */
async function redo(
  over: Partial<RecoverDeps> & { error: string; envStall?: boolean },
  started: { prewarm?: true } = {},
) {
  const task = Task.parse({
    ...TaskData.parse({ projectId: '', title: '对话', mode: 'chat', status: 'running', sessions: { a: 's1' } }),
    id: 't',
    createdAt: at,
    updatedAt: at,
  })
  const def = getCli('pi')!
  let next: AgentCall | undefined
  const call = {
    agentId: 'a',
    sessionKey: 'a',
    prompt: '启动时那句',
    ...started,
    nextPrompt: async (x: string) => `按现在的状态拼的：${x}`,
    onCompacted: () => {},
  } as unknown as AgentCall
  await recoverFailure({
    ctx: { newId: () => 'n', changed: () => {}, signal: new AbortController().signal },
    task,
    def,
    cliId: 'pi',
    model: 'm',
    effort: 'high',
    sessionKey: 'a',
    step: '',
    agentId: 'a',
    cwd: '',
    chat: true,
    resume: true,
    mixed: false,
    prewarm: false,
    lateInput: '后来那句',
    result: { type: 'result', ok: false, error: over.error, envStall: over.envStall },
    r: { code: 0, stderr: '' },
    errors: [],
    rs: freshRetry(),
    recoveryNote: () => {},
    carryForRestart: () => '',
    carryUpto: () => 0,
    carryBudget: () => 1000,
    rerun: async (x: AgentCall) => ((next = x), { ok: true, text: '' }),
    ...over,
    call,
  } as unknown as RecoverDeps)
  return next
}

test('留着的进程处理后来那句时失败，重跑的是后来那句', async () => {
  const cases: [string, { error: string; envStall?: boolean }][] = [
    ['模型不收思考强度', { error: 'reasoning effort is not supported' }],
    ['上下文超长', { error: 'prompt is too long: 210000 tokens > 200000 maximum' }],
    ['请求一直没有回应', { error: '请求超时', envStall: true }],
    ['会话找不到', { error: 'No session found' }],
  ]
  for (const [name, x] of cases) {
    const late = await redo(x)
    assert.equal(late?.prompt, '按现在的状态拼的：后来那句', name)
    assert.ok(!late?.prewarm, name)
    // 提前启动的收到第一句以后和普通一轮一样救：新进程直接答这一句，不再停下等
    const warm = await redo(x, { prewarm: true })
    assert.equal(warm?.prompt, '按现在的状态拼的：后来那句', `${name}（提前启动的）`)
    assert.ok(!warm?.prewarm, `${name}（提前启动的）`)
    // 进程启动时就带着的那句：照旧
    assert.equal((await redo({ ...x, lateInput: undefined }))?.prompt, '启动时那句', name)
  }
})

test('断线续接：接着会话里没做完的往下做；会话也没了时要重做的是后来那句', async () => {
  const x = await redo({ error: 'fetch failed: ECONNRESET' })
  assert.match(x!.prompt, /从中断的地方继续/)
  assert.equal(x!.fresh, '按现在的状态拼的：后来那句')
})
