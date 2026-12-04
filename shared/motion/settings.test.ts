import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MotionSettings, effectiveMotionLevel, motionOffIds } from './settings.ts'
import { MOTION_IDS } from './registry.ts'

const sorted = (a: string[]) => [...a].sort()

test('动效设置：默认是标准档，只关丰富档的几项', () => {
  const s = MotionSettings.parse(undefined)
  assert.equal(s.level, 'standard')
  assert.deepEqual(sorted(motionOffIds(s)), ['number', 'stagger'])
})

test('动效设置：关闭档全部关掉', () => {
  assert.deepEqual(sorted(motionOffIds(MotionSettings.parse({ level: 'off' }))), sorted(MOTION_IDS))
})

test('动效设置：精简档只留弹出和展开', () => {
  const off = motionOffIds(MotionSettings.parse({ level: 'lite' }))
  assert.deepEqual(sorted(MOTION_IDS.filter((id) => !off.includes(id))), ['collapse', 'popup'])
})

test('动效设置：跟随系统时系统减少动态效果按精简处理，不跟随时照旧', () => {
  const s = MotionSettings.parse({ level: 'rich' })
  assert.equal(effectiveMotionLevel(s, true), 'lite')
  assert.equal(effectiveMotionLevel({ ...s, followSystem: false }, true), 'rich')
})

test('动效设置：逐项关掉和循环动画开关都算进去，不认识的 id 丢掉', () => {
  const s = MotionSettings.parse({ level: 'rich', off: ['tabs', 'nope'], loops: false })
  assert.deepEqual(s.off, ['tabs'])
  assert.deepEqual(sorted(motionOffIds(s)), ['loops', 'tabs'])
})

test('动效设置：速度超范围、字段写错都回到默认', () => {
  assert.equal(MotionSettings.parse({ speed: 9 }).speed, 1)
  assert.equal(MotionSettings.parse('x').level, 'standard')
})
