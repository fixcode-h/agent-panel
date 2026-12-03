/**
 * 网页生图提供方注册表：登记、按 id 取、列出状态、撤掉登记只撤自己那一份（插件重启时新的先登记、旧的后撤）
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { imageProvider, imageProviders, registerImageProvider, type ImageGenProvider } from './providers.ts'

const fake = (id: string, ready = true): ImageGenProvider => ({
  id,
  name: id.toUpperCase(),
  plugin: id,
  state: () => ({ ready, detail: ready ? '能用' : '扩展没连上' }),
  generate: async () => [Buffer.from('png')],
})

test('登记后能按 id 取到，列表带上此刻的状态', () => {
  const off = registerImageProvider(fake('a', false))
  assert.equal(imageProvider('a')?.name, 'A')
  assert.deepEqual(
    imageProviders().find((p) => p.id === 'a'),
    { id: 'a', name: 'A', plugin: 'a', parallel: false, caps: { edit: false }, ready: false, detail: '扩展没连上' },
  )
  off()
  assert.equal(imageProvider('a'), undefined)
})

test('同 id 后登记的覆盖前一个，旧的撤登记不会把新的撤掉', () => {
  const offOld = registerImageProvider(fake('b'))
  const next = fake('b')
  const offNew = registerImageProvider(next)
  offOld()
  assert.equal(imageProvider('b'), next)
  offNew()
  assert.equal(imageProvider('b'), undefined)
})

test('状态函数抛错时按不能用列出，不影响别的提供方', () => {
  const off1 = registerImageProvider({
    ...fake('c'),
    state: () => {
      throw new Error('坏了')
    },
  })
  const off2 = registerImageProvider(fake('d'))
  const list = imageProviders()
  assert.equal(list.find((p) => p.id === 'c')?.ready, false)
  assert.equal(list.find((p) => p.id === 'c')?.detail, '坏了')
  assert.equal(list.find((p) => p.id === 'd')?.ready, true)
  off1()
  off2()
})

test('caps.edit 只有真的挂了 edit 才算，别的能力照提供方报的', () => {
  const off1 = registerImageProvider({ ...fake('e'), caps: { references: true, conversation: true, edit: true } })
  const off2 = registerImageProvider({ ...fake('f'), caps: { edit: true }, edit: async () => [] })
  const list = imageProviders()
  assert.deepEqual(list.find((p) => p.id === 'e')?.caps, { references: true, conversation: true, edit: false })
  assert.equal(list.find((p) => p.id === 'f')?.caps?.edit, true)
  off1()
  off2()
})
