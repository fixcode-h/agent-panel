import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getCli } from '../clis.ts'
import { contextBreakdown } from '../context-breakdown.ts'
import { CliSettings } from '../settings-schema.ts'
import { autoCompactPct } from './auto-compact.ts'

test('自动压缩：自家模型交给 CLI，别家的 70%，用户亲手定的优先', () => {
  const claude = getCli('claude')
  const codex = getCli('codex')
  const auto = CliSettings.parse({})
  const map = { modelMap: { 'claude-sonnet-5-5': 'deepseek-v4-flash' } }
  const env = [{ key: 'CLAUDE_AUTOCOMPACT_PCT_OVERRIDE', value: '55' }]
  const cases: [string, number, number][] = [
    ['自家模型', autoCompactPct(claude, auto, 'claude-opus-5-5'), 0],
    ['自家的别名、长上下文后缀', autoCompactPct(claude, auto, 'sonnet[1m]'), 0],
    ['中转接口里带前缀的', autoCompactPct(claude, auto, 'anthropic/claude-opus-5-5'), 0],
    ['没指定模型：CLI 用自己的默认模型', autoCompactPct(claude, auto, ''), 0],
    ['别家的模型', autoCompactPct(claude, auto, 'deepseek-v4-flash'), 70],
    ['名字是自家的、API 里映射成别家的', autoCompactPct(claude, auto, 'claude-sonnet-5-5', map), 70],
    ['没登记自家模型的 CLI 照旧', autoCompactPct(codex, auto, 'gpt-5.6-sol'), 70],
    ['旧设置里存着的默认 70 不算亲手选的', autoCompactPct(claude, CliSettings.parse({ autoCompact: 70 }), 'opus'), 0],
    ['亲手选的 70', autoCompactPct(claude, { ...auto, autoCompactSet: true }, 'claude-opus-5-5'), 70],
    ['旧设置里不是默认值的就是选过的', autoCompactPct(claude, CliSettings.parse({ autoCompact: 50 }), 'opus'), 50],
    ['选了「按 Agent 自己的规则」', autoCompactPct(claude, { ...auto, autoCompact: 0 }, 'deepseek-v4-flash'), 0],
    ['环境变量里自己写了', autoCompactPct(claude, { ...auto, env }, 'claude-opus-5-5'), 55],
    ['下拉里又选了的以下拉为准', autoCompactPct(claude, { autoCompact: 80, autoCompactSet: true, env }, 'opus'), 80],
  ]
  for (const [why, got, want] of cases) assert.equal(got, want, why)
})

test('交给 CLI 决定时「距自动压缩」按它报的触发点算', () => {
  const snapshot = {
    at: '2026-12-23T00:00:00.000Z',
    used: 60_000,
    window: 400_000,
    compactAt: 367_000,
    rows: [
      { key: 'messages' as const, tokens: 60_000 },
      { key: 'buffer' as const, tokens: 33_000 },
    ],
    tools: [],
    memory: [],
    skills: [],
    agents: [],
  }
  const free = (autoCompactPct: number) =>
    contextBreakdown({ used: 60_000, window: 1_000_000, snapshot, autoCompactPct }).rows.find((r) => r.key === 'free')
      ?.tokens
  assert.equal(free(0), 307_000)
  assert.equal(free(70), 640_000)
})
