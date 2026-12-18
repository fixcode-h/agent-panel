/** useResource 的纯逻辑：过期的响应不盖新数据、推送比在路上的请求新、停掉后不再出声。运行：npm run test:unit */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resourceCore, type ResourceState } from './resource-core.ts'

const gate = <T>() => {
  let open!: (v: T) => void
  let fail!: (e: Error) => void
  const p = new Promise<T>((res, rej) => {
    open = res
    fail = rej
  })
  return { p, open, fail }
}

test('先发的请求后回来：只留后发那次的结果', async () => {
  const seen: ResourceState<string>[] = []
  const c = resourceCore<string>((s) => seen.push(s))
  const a = gate<string>()
  const b = gate<string>()
  const ra = c.run(() => a.p)
  const rb = c.run(() => b.p)
  b.open('新')
  await rb
  a.open('旧')
  await ra
  assert.equal(c.state().data, '新')
  assert.equal(c.state().loading, false)
})

test('请求还在路上时推送给了整份：用推送的，请求回来作废', async () => {
  const c = resourceCore<number[]>(() => {})
  const a = gate<number[]>()
  const ra = c.run(() => a.p)
  c.set([1, 2])
  a.open([1])
  await ra
  assert.deepEqual(c.state().data, [1, 2])
})

test('取失败：记下错误并报一次，上一份数据留着；再取成功后错误清掉', async () => {
  const errors: string[] = []
  const c = resourceCore<string>(
    () => {},
    (e) => errors.push(e.message),
  )
  await c.run(async () => '第一份')
  await c.run(async () => {
    throw new Error('断了')
  })
  assert.equal(c.state().data, '第一份')
  assert.equal(c.state().error?.message, '断了')
  assert.deepEqual(errors, ['断了'])
  await c.run(async () => '第二份')
  assert.equal(c.state().error, null)
  assert.equal(c.state().data, '第二份')
})

test('停掉之后回来的结果和错误都不要', async () => {
  const seen: unknown[] = []
  const errors: unknown[] = []
  const c = resourceCore<string>(
    (s) => seen.push(s),
    (e) => errors.push(e),
  )
  const a = gate<string>()
  const ra = c.run(() => a.p)
  const before = seen.length
  c.stop()
  a.fail(new Error('晚到的错'))
  await ra
  c.set('x')
  assert.equal(seen.length, before)
  assert.deepEqual(errors, [])
})

test('set 可以按上一份算', () => {
  const c = resourceCore<number>(() => {})
  c.set(1)
  c.set((cur) => (cur ?? 0) + 1)
  assert.equal(c.state().data, 2)
})
