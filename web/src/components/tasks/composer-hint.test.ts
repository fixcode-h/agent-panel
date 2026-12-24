import assert from 'node:assert/strict'
import test from 'node:test'
import { setLang } from '@shared/i18n'
import { FlowRun, type FlowRunPhase } from '@shared/tasks/flow-schema'
import { runOverHint } from './composer-hint'

test('运行不收话时的占位：待合回的能在流程图里退回重跑，结束了的看有没有发起它的对话；还在跑的照常', () => {
  setLang('zh')
  const hint = (phase: FlowRunPhase, owner: string) => runOverHint({ flowRun: FlowRun.parse({ owner, phase }) })
  assert.match(hint('ready', 'boss'), /等发起它的对话合回.*流程图里选中它，退回重跑/)
  assert.match(hint('cancelled', 'boss'), /从发起它的对话发起/)
  for (const phase of ['ready', 'cancelled'] as const) assert.match(hint(phase, ''), /流程图里选中它，退回重跑/)
  assert.equal(hint('running', 'boss'), '')
})
