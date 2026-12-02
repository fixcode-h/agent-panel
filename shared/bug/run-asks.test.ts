import assert from 'node:assert/strict'
import test from 'node:test'
import { addRunAsk, openRunAsk, runAskPrompt, sameScenario, settleRunAsk } from './run-asks.ts'
import { scenarioOf } from './self-check.ts'
import type { TaskBug } from './task-bug.ts'

/** 子对话请主对话代跑测试脚本（ADR 0093）：按脚本对上、结论和 ue_gametest 的报告同形 */
test('脚本路径：斜杠、.json、大小写、相对不同的根都算同一份', () => {
  assert.ok(sameScenario('regression/home/color.json', 'Regression\\home\\color'))
  assert.ok(sameScenario('docs/GameTest/regression/home/color.json', 'regression/home/color'))
  assert.ok(!sameScenario('regression/home/color', 'regression/home/colour'))
  assert.ok(!sameScenario('', 'x'))
})

test('同一份脚本重请换成新的；跑完记下结论，交回的输出能读出 succeeded，期望对不上时直说', () => {
  const bug: Pick<TaskBug, 'runAsks'> = {}
  addRunAsk(bug, { scenario: 'regression/home/color.json', expect: 'red', why: '改前复现' }, 'r1', 'x')
  addRunAsk(bug, { scenario: 'regression/home/color', expect: 'red', why: '改前复现' }, 'r2', 'y')
  assert.deepEqual(
    bug.runAsks?.map((x) => x.id),
    ['r2'],
  )
  const ask = openRunAsk(bug, 'Regression/Home/Color.json')!
  const v = { scenario: 'regression/home/color.json', passed: true, run: 'gt-9', name: '换色' }
  const out = settleRunAsk(ask, v, 'z')
  assert.equal(scenarioOf(out)?.succeeded, true)
  assert.equal(scenarioOf(out)?.run, 'gt-9')
  assert.equal(openRunAsk(bug, 'regression/home/color'), undefined)
  assert.match(runAskPrompt(ask, v), /和你期望的「失败」不一样/)
})
