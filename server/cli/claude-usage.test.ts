import assert from 'node:assert/strict'
import test from 'node:test'
import { parseClaudeUsage } from './claude-usage.ts'

// get_usage 的回复形状照 @anthropic-ai/claude-agent-sdk 的 SDKControlGetUsageResponse
test('订阅账号：5 小时、每周、按模型的每周都列出来，重置时间转成毫秒', () => {
  const l = parseClaudeUsage({
    subscription_type: 'max',
    rate_limits_available: true,
    rate_limits: {
      five_hour: { utilization: 42, utilization_precise: 42.3, resets_at: '2026-12-11T08:00:00Z' },
      seven_day: { utilization: 18, resets_at: '2026-12-15T00:00:00Z' },
      seven_day_opus: null,
      model_scoped: [{ display_name: 'Fable', utilization: 100, resets_at: null }],
    },
  })
  assert.ok(l)
  assert.equal(l.plan, 'max')
  assert.deepEqual(
    l.windows.map((w) => [w.id, w.usedPercent, w.minutes, w.label]),
    [
      ['five_hour', 42.3, 300, undefined],
      ['seven_day', 18, 10080, undefined],
      ['model:Fable', 100, 10080, 'Fable'],
    ],
  )
  assert.equal(l.windows[0]?.resetsAt, Date.parse('2026-12-11T08:00:00Z'))
  assert.equal(l.windows[2]?.resetsAt, undefined)
  assert.equal(l.limited, true)
})

test('API Key 登录：没有额度，不显示', () => {
  assert.equal(
    parseClaudeUsage({ subscription_type: null, rate_limits_available: false, rate_limits: null }),
    undefined,
  )
  assert.equal(parseClaudeUsage(undefined), undefined)
})
