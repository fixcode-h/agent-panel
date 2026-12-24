/**
 * 设置左栏哪些页要列出来。运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import HOST_MODULES from '@shared/plugins/host-modules.json'
import {
  KNOWLEDGE_SECTIONS,
  MERGED_SECTIONS,
  PLUGIN_ONLY,
  sectionShown,
  sectionsFor,
  showsSaveStatus,
} from './settings-sections'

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

test('自己存的页闲着时不写「已自动保存」；还在存、没存上、填错了在哪一页都显示', () => {
  for (const id of ['plugin-params:demo', 'chat-memory', 'deploy', 'plugins', 'data']) {
    assert.equal(showsSaveStatus({ id }, 'idle', false), false, id)
    assert.equal(showsSaveStatus({ id }, 'saved', false), false, id)
    assert.equal(showsSaveStatus({ id }, 'saving', false), true, id)
    assert.equal(showsSaveStatus({ id }, 'error', false), true, id)
    assert.equal(showsSaveStatus({ id }, 'idle', true), true, id)
  }
  assert.equal(showsSaveStatus({ id: 'general' }, 'idle', false), true)
  assert.equal(showsSaveStatus({ id: 'cli:demo', cli: {} as never }, 'saved', false), true)
})

test('哪些页写「已自动保存」和页面真的把谁交给自动保存一致：加一页忘了登记就在这里报', () => {
  const src = readFileSync(new URL('../../pages/SettingsPage.tsx', import.meta.url), 'utf8')
  const body = src.slice(src.indexOf('function SettingsContent('), src.indexOf('export function SettingsDialog('))
  const pages = [...body.matchAll(/cur\.id === '([\w-]+)' && ([\s\S]*?)(?=\n\s*\{(?:cur|mcpPage|inPlugin)|$)/g)]
  assert.ok(pages.length > 20)
  for (const [, id, jsx] of pages)
    assert.equal(
      showsSaveStatus({ id }, 'idle', false),
      /setPart[(=]|ctx\.patchGeneral|setDrafts|cli=\{cli\}/.test(jsx),
      id,
    )
})

test('旧入口（openSettings 的旧 id）都落到还在的页上：对不上时设置打开是空白的；搜旧页名也找得到', () => {
  const ids = new Set(sectionsFor([], []).map((s) => s.id))
  for (const to of Object.values({ ...KNOWLEDGE_SECTIONS, ...MERGED_SECTIONS })) assert.ok(ids.has(to), to)
  assert.equal(sectionsFor([], []).find((s) => s.aliases?.includes('API 配置'))?.id, 'models')
})
