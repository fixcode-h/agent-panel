/**
 * 随包内容解到安装目录、原地读（用户 2026-12-16）：按版本分目录、同一份不重写、安装目录写不了时退到数据目录的缓存。
 * 数据目录、安装目录都换成临时的：store.ts 在模块顶层就算数据目录，要在 import 之前设好
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const home = mkdtempSync(path.join(tmpdir(), 'resources-'))
const app = path.join(home, 'app')
mkdirSync(app, { recursive: true })
process.env.AGENT_PANEL_DATA = path.join(home, 'data')
process.env.AGENT_PANEL_APP_DIR = app
process.env.AGENT_PANEL_VERSION = '1.2.3'

const { ensureResources, resetResources, resourceRoots } = await import('./resources.ts')

const files = (text: string) => () =>
  new Map([
    ['coding/demo/SKILL.md', Buffer.from(text)],
    ['coding/demo/scripts/run.sh', Buffer.from('#!/bin/sh\n')],
  ])

test('解到 <安装目录>/resources/<版本>/<种类>：同一份不重写，换了内容整份换掉，别的版本的目录清掉', async () => {
  const [inApp] = resourceRoots()
  mkdirSync(path.join(inApp!, '1.0.0', 'skills'), { recursive: true })
  const dir = await ensureResources('skills', files('第一版'))
  assert.equal(dir, path.join(app, 'resources', '1.2.3', 'skills'))
  assert.equal(readFileSync(path.join(dir, 'coding/demo/SKILL.md'), 'utf8'), '第一版')
  if (process.platform !== 'win32') assert.ok(statSync(path.join(dir, 'coding/demo/scripts/run.sh')).mode & 0o100)
  // 一个进程里只解一次
  assert.equal(await ensureResources('skills', files('不会用到')), dir)
  assert.equal(readFileSync(path.join(dir, 'coding/demo/SKILL.md'), 'utf8'), '第一版')

  // 重启后（内容一样）：不重写
  const mtime = statSync(path.join(dir, 'coding/demo/SKILL.md')).mtimeMs
  resetResources()
  await ensureResources('skills', files('第一版'))
  assert.equal(statSync(path.join(dir, 'coding/demo/SKILL.md')).mtimeMs, mtime)

  // 同一个版本号内容变了（开发时重新出包）：整份换掉，多出来的旧文件不留
  writeFileSync(path.join(dir, 'coding/demo/stale.md'), '旧的')
  resetResources()
  await ensureResources('skills', files('第二版'))
  assert.equal(readFileSync(path.join(dir, 'coding/demo/SKILL.md'), 'utf8'), '第二版')
  assert.ok(!existsSync(path.join(dir, 'coding/demo/stale.md')))
  // 别的版本留下的目录清掉（后台做，等一下）
  for (let i = 0; i < 50 && existsSync(path.join(inApp!, '1.0.0')); i++) await new Promise((r) => setTimeout(r, 20))
  assert.ok(!existsSync(path.join(inApp!, '1.0.0')))
})

test('安装目录写不了：退到数据目录的 cache/resources，照样能用', async () => {
  // 用「安装目录其实是个文件」模拟写不了：建目录一定失败，root 用户、Windows 上也一样
  const blocked = path.join(home, 'blocked')
  writeFileSync(blocked, '')
  process.env.AGENT_PANEL_APP_DIR = path.join(blocked, 'app')
  try {
    resetResources()
    const dir = await ensureResources('docs', () => new Map([['a.md', Buffer.from('说明')]]))
    assert.equal(dir, path.join(process.env.AGENT_PANEL_DATA!, 'cache', 'resources', '1.2.3', 'docs'))
    assert.equal(readFileSync(path.join(dir, 'a.md'), 'utf8'), '说明')
  } finally {
    process.env.AGENT_PANEL_APP_DIR = app
  }
})
