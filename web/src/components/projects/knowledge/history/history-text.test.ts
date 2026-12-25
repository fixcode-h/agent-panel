import assert from 'node:assert/strict'
import test from 'node:test'
import { setLang } from '@shared/i18n'
import { lessonOf } from '@shared/knowledge/history/lesson'
import { HistoryItem } from '@shared/knowledge/history/types'
import { foldedOf, toPick, whenText } from './history-text'

const item = (id: string, more: object = {}) =>
  HistoryItem.parse({
    id,
    kind: 'rule',
    title: id,
    quotes: [{ task: 't', msg: id, at: '2026-12-01T00:00:00.000Z', text: id }],
    ...more,
  })

test('默认勾哪些：说法打架、文件不在了、范围没核对上的不勾，用户点过的以他点的为准；折着的数得出来', () => {
  setLang('zh')
  const items = [
    item('ok', { paths: ['a.ts'] }),
    item('lost', { lost: ['x/'] }),
    item('gone', { paths: ['b.ts'], gone: true }),
    item('against', { against: { label: 'AGENTS.md', text: '' } }),
    item('off', { paths: ['c.ts'] }),
    item('done', { state: 'recorded' }),
    item('fact', { kind: 'fact' }),
  ]
  const r = toPick(items, { off: false, lost: true }, [])
  assert.deepEqual(r.picked.map((i) => i.id).sort(), ['fact', 'lost', 'ok'])
  assert.equal(r.lessons.length, 5)
  assert.equal(foldedOf(r.lessons, false).length, 0, '只多一条时直接列出来')
  assert.equal(foldedOf([...r.lessons, items[0]], false).length, 2)
  assert.equal(whenText(items[1]), '每个新对话开头提醒')
  // 只写了程序名的不会存（跑它的什么命令都会提醒），页面上也不能说会提醒
  assert.equal(whenText(item('git', { commands: ['git'] })), '每个新对话开头提醒')
  assert.equal(whenText(item('npm', { commands: ['git', 'npm run lint'] })), '跑 npm run lint 前提醒')
})

test('哪儿都要照做的太多，新对话开头连标题都放不下时，勾着就告诉用户有几条', () => {
  const many = Array.from({ length: 80 }, (_, i) =>
    item(`${i} 这是一条写得比较长、哪儿都要照做的规矩，标题就有四十来个字`),
  )
  const none = toPick(many.slice(0, 5), {}, [])
  assert.equal(none.unseen, 0)
  const all = toPick(many, {}, [])
  assert.ok(all.unseen > 10 && all.unseen < 80, String(all.unseen))
  // 都写了文件的执行中会推，不占开头；项目里本来就放不下的，不算到这次勾上的头上
  const byFile = many.map((i) => ({ ...i, paths: ['a.ts'] }))
  const now = many.flatMap((i) => lessonOf(i).l ?? [])
  assert.equal(toPick(byFile, {}, now).unseen, 0)
  assert.equal(toPick([...byFile, item('没写文件的')], {}, now).unseen, 1)
})
