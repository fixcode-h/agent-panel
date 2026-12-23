/**
 * 「最新的一轮回复」是哪一段：运行区（子对话、子任务、后台命令、工作流运行）挂在它下面。
 * 这里测的就是界面上的口径——用户点发送后那条消息自己成一段，原来那轮回复仍算最新，
 * 运行区不会在 AI 说出第一句话之前整块消失。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { changesTurnIndex, endTurnIndex, latestTurnIndex, liveTurnIndex } from './latest-turn.ts'

const turn = { kind: 'turn' }
const msg = { kind: 'msg' }
const steps = { kind: 'steps' }
const run = { kind: 'run' }

test('最后一段就是那一轮回复：直接指向它', () => {
  assert.equal(latestTurnIndex([msg, turn]), 1)
})

test('尾部是刚发出的用户消息：仍然指向前面那一轮回复（发送瞬间的运行区靠它不消失）', () => {
  assert.equal(latestTurnIndex([msg, turn, msg]), 1)
})

test('尾部连着几条用户消息：跳过它们，仍然指向那一轮回复', () => {
  assert.equal(latestTurnIndex([turn, msg, msg]), 0)
})

test('AI 开始输出后新的一轮成为最新', () => {
  assert.equal(latestTurnIndex([msg, turn, msg, turn]), 3)
})

test('尾部是节点输出段：不往前挂到旧的一轮上（避免运行区挂在早就结束的回复下面）', () => {
  assert.equal(latestTurnIndex([msg, turn, steps]), -1)
})

test('尾部是工作流运行卡片：同样不往前挂', () => {
  assert.equal(latestTurnIndex([turn, run]), -1)
})

test('只有用户消息、还没有任何一轮回复：没有最新的一轮', () => {
  assert.equal(latestTurnIndex([msg]), -1)
})

test('空对话：没有最新的一轮', () => {
  assert.equal(latestTurnIndex([]), -1)
})

test('在输出的一轮：不在跑时没有', () => {
  assert.equal(
    liveTurnIndex([msg, turn], false, () => true),
    -1,
  )
})

test('在输出的一轮：最后一段就是它', () => {
  assert.equal(
    liveTurnIndex([msg, turn], true, () => false),
    1,
  )
})

test('在输出的一轮：后面插进这一轮的用户消息不让它提前收起', () => {
  assert.equal(
    liveTurnIndex([msg, turn, msg, msg], true, () => true),
    1,
  )
})

test('在输出的一轮：尾部是新起一轮的消息时前面那轮不算在输出', () => {
  assert.equal(
    liveTurnIndex([msg, turn, msg], true, () => false),
    -1,
  )
})

test('在输出的一轮：中间隔着别的段就停', () => {
  assert.equal(
    liveTurnIndex([turn, steps, msg], true, () => true),
    -1,
  )
  assert.equal(
    liveTurnIndex([turn, run], true, () => true),
    -1,
  )
})

const note = { kind: 'msg', system: true }
const isNote = (b: { kind: string; system?: boolean }) => !!b.system

test('收尾的一轮：后面只跟着面板写的说明（面板重启时中断、没拿到用量）时还是它，改动卡片不消失', () => {
  assert.equal(endTurnIndex([msg, turn], isNote), 1)
  assert.equal(endTurnIndex([msg, turn, note, note], isNote), 1)
})

test('收尾的一轮：用户又说了话、中间隔着别的段、只有说明时都没有', () => {
  assert.equal(endTurnIndex([msg, turn, msg], isNote), -1)
  assert.equal(endTurnIndex([msg, turn, msg, note], isNote), -1)
  assert.equal(endTurnIndex([turn, steps, note], isNote), -1)
  assert.equal(endTurnIndex([note], isNote), -1)
  assert.equal(endTurnIndex([], isNote), -1)
})

test('改动卡片挂在哪一轮：用户又说了一句、CLI 没起来就报错时还挂在前面那一轮，不然没处撤销', () => {
  assert.equal(changesTurnIndex([msg, turn], isNote), 1)
  assert.equal(changesTurnIndex([msg, turn, note], isNote), 1)
  assert.equal(changesTurnIndex([msg, turn, msg, note], isNote), 1)
  assert.equal(changesTurnIndex([msg, turn, msg, note, msg, note], isNote), 1)
  // 刚发出去、还没回复的是下一轮的事；中间隔着别的段、从没回复过的没有
  assert.equal(changesTurnIndex([msg, turn, msg], isNote), -1)
  assert.equal(changesTurnIndex([msg, turn, msg, note, msg], isNote), -1)
  assert.equal(changesTurnIndex([turn, steps, note], isNote), -1)
  assert.equal(changesTurnIndex([msg, note], isNote), -1)
  assert.equal(changesTurnIndex([], isNote), -1)
})
