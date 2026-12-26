import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { DirInfo } from '@shared/schema'
import { dirReady, saveHint } from './save-hint'

const dir = (over: Partial<DirInfo> = {}): DirInfo => ({
  path: '/code/app',
  exists: true,
  isDir: true,
  gitBranch: 'main',
  initialized: false,
  ...over,
})
const base = { isNew: true, name: 'app', path: '/code/app', dir: dir(), hasWorkflow: true, initialized: true }
const ready = (d: DirInfo | null | undefined, isNew = true) => dirReady(isNew, '/code/app', d)

test('没初始化只提醒：目录可用就能创建，提示点了去「AI 初始化」', () => {
  assert.equal(ready(dir()), true)
  assert.equal(saveHint({ ...base, initialized: false })?.section, 'init')
  // 已有的旧项目也一样：能保存，只提醒
  assert.equal(saveHint({ ...base, isNew: false, initialized: false })?.section, 'init')
  assert.equal(saveHint(base), null)
})

test('新建项目没有能用的目录还是不能创建，提示点了去「常规」', () => {
  assert.equal(dirReady(true, ' ', null), false)
  assert.equal(ready(undefined), false)
  assert.equal(ready(dir({ exists: false, isDir: false })), false)
  assert.equal(ready(dir({ isDir: false })), false)
  // 检查接口自己出错：不拦，由创建那一步报错
  assert.equal(ready(null), true)
  const section = (over: Partial<Parameters<typeof saveHint>[0]>) =>
    saveHint({ ...base, initialized: false, ...over })?.section
  assert.equal(section({ path: ' ', dir: null }), 'general')
  assert.equal(section({ dir: dir({ exists: false, isDir: false }) }), 'general')
  // 名称空着也存不了：不能只说「建议初始化」，像是还被初始化拦着
  assert.equal(section({ name: ' ' }), 'general')
  // 还在检查目录：先不说话
  assert.equal(section({ dir: undefined }), undefined)
})

test('已有项目的目录没了照样能改设置；没有工作流时先说工作流', () => {
  assert.equal(ready(dir({ exists: false, isDir: false }), false), true)
  assert.equal(ready(null, false), true)
  assert.equal(saveHint({ ...base, isNew: false, dir: null }), null)
  assert.equal(saveHint({ ...base, hasWorkflow: false, initialized: false })?.section, 'workflows')
})
