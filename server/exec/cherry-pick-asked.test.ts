/** cherry-pick 是不是用户要的（server/exec/cherry-pick-asked.ts）。运行：npm run test:unit */
import assert from 'node:assert/strict'
import test from 'node:test'
import type { Task } from '../../shared/schema.ts'
import { askedOrAsk, userAsked } from './cherry-pick-asked.ts'

const user = (...xs: string[]) =>
  ({ messages: xs.map((text, i) => ({ id: `m${i}`, role: 'user', text })) }) as unknown as Task

test('用户说过要搬：不要求固定说法，最近几条都算；面板推的不算，「提到」这类日常说法不算', () => {
  for (const said of [
    '把这次的修复 cherry-pick 到 release',
    'cherrypick下',
    '这个也合到 release/1.2 上',
    '这个也搬过去吧',
    '这个分支也搬运下',
    '同步过来一份',
    '搬过去，但不要搬资源',
    '先别搬 lua，资源先搬过去',
    // 「分别」不是「别」，问句和催促也不是不让搬
    '把 1267576 分别搬到 1_0 和 1_1',
    '1267576 分别 cherry-pick 到两个目标',
    '分别合并到两个分支',
    '怎么还不搬过去',
    '能不能搬过去',
    '别管冲突直接搬过去',
    '现在可以搬了',
    '搬 CL 1569031',
  ])
    assert.equal(userAsked(user(said), 'release/1.2'), true, said)
  const notAsked = ['修一下跑测图标', '你提到的那个问题再看看', '拿到日志了吗', '把这个按钮挪到右边', '不要照搬旧代码']
  const refused = [
    '这个先别搬，我再看看',
    '不用搬了',
    '先不要 cherry-pick',
    '别把它合到 release',
    '先别搬，等我看完再搬',
    '先不要搬，等我确认了再搬过去',
    '等我看完再搬过去',
    '先别把这个 changelist 搬过去',
    '先别往 release 搬',
    '暂时不搬过去',
    '现在还不能搬过去',
    '别擅自搬过去',
  ]
  for (const said of [...notAsked, ...refused]) assert.equal(userAsked(user(said), 'release'), false, said)
  assert.equal(userAsked(user('放 1_1 里'), ['G:\\p\\1_0', 'G:\\p\\1_1']), true, '点了目标的名字')
  assert.equal(
    userAsked({ messages: [{ role: 'user', text: 'cherry-pick 过去', panel: 'build' }] } as unknown as Task, 'x'),
    false,
  )
  // 用户先说要搬、Agent 问一句、用户补一句：补的那句没有关键词也算；又聊了好几句别的就不算
  assert.equal(userAsked(user('把这个 cherry-pick 过去', '只要 lua'), 'release'), true)
  assert.equal(userAsked(user('cherry-pick 过去', 'a', 'b', 'c'), 'release'), false)
  // 只缩小范围的不算不让搬；带「先」的是叫停
  for (const more of ['只要 lua，资源不用搬', '表格不要合并', '其他的不用搬了'])
    assert.equal(userAsked(user('cherry-pick 过去', more), 'release'), true, more)
  assert.equal(userAsked(user('cherry-pick 过去', '资源先别搬'), 'release'), false)
  // 说了先别搬以后只是提到目标的名字，不算同意；名字是别的词的一部分也不算提到
  assert.equal(userAsked(user('先别搬', '1_1 里那个报错先看下'), ['G:\\p\\1_1']), false)
  assert.equal(userAsked(user('先别搬', '可以搬了'), ['G:\\p\\1_1']), true)
  assert.equal(userAsked(user('MainMenu.lua 里还有个报错'), ['G:\\p\\main']), false)
})

test('同一批、同一个目标要求过就不再问；换了批次或目标要问，没同意下次还问', async () => {
  const batch = (id: string) => ({ ids: [`cl:${id}`], what: id })
  const asked: string[] = []
  const say = (ok: boolean) => async (info: { what: string; targets: string[] }) => {
    asked.push(`${info.what}→${info.targets.join()}`)
    return { ok, info: '' }
  }
  const run = (task: Task, id: string, targets: string[], ok = true) =>
    askedOrAsk({ ...task, id: 'pick-1' }, ['A', 'B', 'C'], targets, batch(id), say(ok))
  assert.equal((await run(user('cherrypick下'), '8', ['A', 'B'])).ok, true)
  // 2026-12-23 导出里的原话：第一次 B 没搬成，来回说了几句之后再搬 B 被拒
  const later = user('cherrypick下', '我本地不是这个啊', '你帮我加下', '可以了')
  assert.equal((await run(later, '8', ['b'])).ok, true)
  assert.deepEqual(asked, [])
  assert.equal((await run(later, '8', ['C'], false)).ok, false)
  assert.equal((await run(later, '8', ['C'])).ok, true)
  assert.equal((await run(later, '8', ['A', 'B', 'C'])).ok, true)
  assert.equal((await run(later, '9', ['A'])).ok, true)
  assert.deepEqual(asked.splice(0), ['8→C', '8→C', '9→A'])

  // 说了先别搬：以前要求过的也要重新问；在卡上点了同意以后，那句就不再管用
  const wait = user('cherrypick下', '先别搬，等我看完', '好', '继续', '日志呢')
  assert.equal((await run(wait, '8', ['A'], false)).ok, false)
  assert.equal((await run(wait, '8', ['A'])).ok, true)
  assert.equal((await run(wait, '8', ['A'])).ok, true)
  assert.deepEqual(asked, ['8→A', '8→A'])
})
