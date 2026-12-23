/**
 * 设置左栏哪些页要列出来。运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import HOST_MODULES from '@shared/plugins/host-modules.json'
import { PLUGIN_ONLY, sectionShown } from './settings-sections'

const plugin = (enabled: boolean, server: string[]) => ({ enabled, manifest: { hostModules: { server } } })

test('风格库：有开着的插件声明要用才列出来，不认插件名', () => {
  assert.equal(sectionShown('styles', []), false)
  assert.equal(sectionShown('styles', [plugin(true, ['server/log'])]), false)
  assert.equal(sectionShown('styles', [plugin(false, ['server/styles'])]), false)
  assert.equal(sectionShown('styles', [plugin(true, ['server/log']), plugin(true, ['server/styles'])]), true)
})

test('别的页不受插件影响', () => {
  for (const id of ['general', 'plugins', 'data']) assert.equal(sectionShown(id, []), true)
})

test('写进表里的模块都是真开放的：改名或收回了要一起改，否则这一页会一直不出现', () => {
  const open = new Set([...HOST_MODULES.web, ...HOST_MODULES.server])
  for (const key of Object.values(PLUGIN_ONLY).flat()) assert.ok(open.has(key), key)
})
