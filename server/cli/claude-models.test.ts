import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseClaudeModels } from './claude-models.ts'

const EFFORTS = ['off', 'low', 'medium', 'high', 'xhigh', 'max']

// Claude Code 2.1.337 initialize 回复里的 models（节选）
const SAMPLE = [
  {
    value: 'default',
    resolvedModel: 'claude-opus-5-5',
    displayName: 'Default (recommended)',
    description: 'Use the default model (currently Opus 5.5) · $4/$20 per Mtok',
    supportsEffort: true,
    supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    value: 'opus',
    resolvedModel: 'claude-opus-5-5',
    displayName: 'Opus',
    description: 'Opus 5.5 · Best for everyday, complex tasks · $4/$20 per Mtok',
    supportsEffort: true,
    supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    value: 'fable',
    resolvedModel: 'claude-fable-5-2',
    displayName: 'Fable',
    description: 'Fable 5.2 · Most capable for your hardest and longest-running tasks · $8/$40 per Mtok',
    supportedEffortLevels: ['low', 'high', 'ultra'],
    supportsThinkingOff: true,
  },
]

test('Claude Code 的模型列表按具体型号列，default 只标默认', () => {
  const list = parseClaudeModels(SAMPLE, EFFORTS)
  assert.deepEqual(
    list.map((m) => m.id),
    ['claude-opus-5-5', 'claude-fable-5-2'],
  )
  assert.equal(list[0].isDefault, true)
  assert.equal(list[0].label, 'Opus 5.5')
  assert.equal(list[0].description, 'Best for everyday, complex tasks · $4/$20 per Mtok')
  // 面板不认的强度（ultra）不放；能关思考时补上 off
  assert.deepEqual(list[1].efforts, ['off', 'low', 'high'])
})

test('default 指向的型号没有单独的选项时也列出来', () => {
  const list = parseClaudeModels([{ ...SAMPLE[0], resolvedModel: 'claude-x-1' }, SAMPLE[2]], EFFORTS)
  assert.deepEqual(
    list.map((m) => [m.id, !!m.isDefault]),
    [
      ['claude-fable-5-2', false],
      ['claude-x-1', true],
    ],
  )
})

test('回复不是数组时返回空', () => {
  assert.deepEqual(parseClaudeModels(undefined, EFFORTS), [])
})
