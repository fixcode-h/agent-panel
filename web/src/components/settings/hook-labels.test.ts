import assert from 'node:assert/strict'
import test from 'node:test'
import { missingEventsNote } from './hook-labels'

test('各 CLI 的事件：有装不上的写明原因，全都装得上不写', () => {
  const all = ['turn.beforeEnd', 'tool.before', 'tool.after', 'context.restored'] as const
  const old = (min: string, events: readonly (typeof all)[number][] = all) => events.map((event) => ({ event, min }))
  assert.equal(missingEventsNote([...all], []), '')
  assert.match(missingEventsNote([], []), /没有能装的钩子事件/)
  // 一个勾选框都没有时不能空着：几个事件要的版本一样，只说一遍
  assert.match(missingEventsNote([], old('2.1.0')), /^版本太低，要 2\.1\.0 以上才能装钩子/)
  assert.equal(
    missingEventsNote(['turn.beforeEnd', 'tool.before', 'tool.after'], old('2.3.0', ['context.restored'])),
    '版本太低，这些事件装不上：压缩后要 2.3.0 以上',
  )
})
