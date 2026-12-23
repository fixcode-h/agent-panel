import assert from 'node:assert/strict'
import test from 'node:test'
import { chooseTargets, pickEach } from './cherry-pick-targets.ts'

const all = ['G:\\Project\\main', 'G:\\Project\\release', 'hotfix']

test('cherry-pick 选目标：不写就是全部；全名、目录最后一段、大小写和斜杠不同都认；设置外的整次拒绝', () => {
  assert.deepEqual(chooseTargets(all, undefined), { targets: all })
  assert.deepEqual(chooseTargets(all, []), { targets: all })
  assert.deepEqual(chooseTargets(all, ['g:/project/release/']), { targets: ['G:\\Project\\release'] })
  assert.deepEqual(chooseTargets(all, ['main', 'HOTFIX', 'main']), { targets: ['G:\\Project\\main', 'hotfix'] })
  const bad = chooseTargets(all, ['dev'])
  assert.ok('info' in bad && /dev/.test(bad.info) && /G:\\Project\\main/.test(bad.info))
})

test('cherry-pick 逐个目标搬：一个目标原样返回；多个分段报告；停在冲突上不再往下搬并写清怎么接着搬', async () => {
  const one = await pickEach(['a'], async () => ({ ok: true, info: '搬好了' }))
  assert.deepEqual(one, { ok: true, info: '搬好了' })

  const ran: string[] = []
  const two = await pickEach(['a', 'b'], async (t) => {
    ran.push(t)
    return t === 'a' ? { ok: true, info: 'a 好了' } : { ok: false, info: 'b 没检出' }
  })
  assert.deepEqual(ran, ['a', 'b'], '一个失败不挡别的目标')
  assert.equal(two.ok, false)
  assert.match(two.info, /2 个目标，1 个搬好、1 个没搬成[\s\S]*【a】\na 好了[\s\S]*【b】没搬成：\nb 没检出/)
  assert.match(two.info, /没搬成的：b。[\s\S]*targets: \["b"\] 调用一次[\s\S]*不用再问/, '写清只重搬没成的')
  const none = await pickEach(['a', 'b'], async () => ({ ok: false, info: '编号不对' }))
  assert.match(none.info, /都没搬成/)
  assert.doesNotMatch(none.info, /调用一次/, '全没成时原因在各段里，不叫它只重搬几个')

  // 上次的冲突没解完：resume 就是接着搬这批，不能叫它再用同样的 commits 搬一遍（会造出假冲突）
  const wait = await pickEach(['a', 'b'], async (t) =>
    t === 'a' ? { ok: false, info: '还没解完', waiting: true } : { ok: true, info: 'ok' },
  )
  assert.equal(wait.ok, false)
  assert.match(
    wait.info,
    /1 个搬好、1 个上次的冲突还没解完[\s\S]*resume: true、targets: \["a"\][\s\S]*不要再用 commits/,
  )
  assert.doesNotMatch(wait.info, /没搬成的：/)

  const seen: string[] = []
  const stop = await pickEach(['a', 'b', 'c'], async (t) => {
    seen.push(t)
    return t === 'a' ? { ok: true, info: '停在冲突', stopped: true } : { ok: true, info: 'ok' }
  })
  assert.deepEqual(seen, ['a'])
  assert.equal(stop.stopped, true)
  assert.match(stop.info, /停在代码冲突上[\s\S]*targets: \["a"\][\s\S]*targets: \["b", "c"\][\s\S]*还没搬：b、c/)

  // 最后一个停在冲突上、或者只搬过去一部分：不能说「都搬好了」
  const last = await pickEach(['a', 'b', 'c'], async (t) => ({
    ok: t !== 'a',
    info: t,
    ...(t === 'b' ? { partial: true } : t === 'c' ? { stopped: true } : {}),
  }))
  assert.equal(last.stopped, true)
  assert.match(last.info, /3 个目标，1 个搬过去了但还有要处理的.*1 个没搬成、1 个停在代码冲突上/)
  assert.match(last.info, /没搬成的：a。[\s\S]*停在「c」[\s\S]*targets: \["c"\] 接着搬完它。/)
})
