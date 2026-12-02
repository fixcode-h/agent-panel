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
  assert.match(two.info, /2 个目标[\s\S]*【a】\na 好了[\s\S]*【b】没搬成：\nb 没检出/)

  const seen: string[] = []
  const stop = await pickEach(['a', 'b', 'c'], async (t) => {
    seen.push(t)
    return t === 'a' ? { ok: true, info: '停在冲突', stopped: true } : { ok: true, info: 'ok' }
  })
  assert.deepEqual(seen, ['a'])
  assert.equal(stop.stopped, true)
  assert.match(stop.info, /还没搬：b、c[\s\S]*targets: \["a"\][\s\S]*targets: \["b", "c"\]/)
})
