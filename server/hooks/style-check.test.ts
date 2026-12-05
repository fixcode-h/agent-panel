import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { HookFacts } from '../../shared/hooks/index.ts'
import { forgetStyleChecks, styleCheck } from './style-check.ts'

const edit = (file: string, input: Record<string, unknown>): HookFacts => ({
  tool: { kind: 'edit', name: 'Edit', input, path: file, paths: [file] },
})

test('风格检查：对照文件原有的 ---@field 查新增的行，同一条一个对话只提醒一次，压缩后再提醒', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'style-check-'))
  try {
    const file = path.join(dir, 'Script/ZoneMgr.lua')
    await writeFile(path.join(dir, 'ZoneMgr.lua'), '---@class ZoneMgr\n---@field State number 当前阶段\n')
    const check = styleCheck({ taskId: 'style-check-t1', cwd: dir })
    const add = { old_string: 'end', new_string: '    self.State = 1\n    self.Count = 0\nend' }
    // 文件不存在（读不到原文）：State 也算没声明
    assert.match(await check.before(edit(file, add)), /`State`、`Count` 没声明/)
    const real = path.join(dir, 'ZoneMgr.lua')
    const first = await check.before(edit(real, add))
    assert.match(first, /`ZoneMgr\.lua` 这次的改动不符合 lua-code-style/)
    assert.match(first, /`Count` 没声明/)
    assert.doesNotMatch(first, /`State`/)
    assert.equal(await check.before(edit(real, add)), '')
    forgetStyleChecks('style-check-t1')
    assert.match(await check.before(edit(real, add)), /`Count` 没声明/)
    // 不是改文件、不是 Lua 的都不查
    assert.equal(await check.before({ tool: { kind: 'read', name: 'Read', input: {}, path: real, paths: [real] } }), '')
    assert.equal(await check.before(edit(path.join(dir, 'a.ts'), { new_string: 'self.x = 1' })), '')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('风格检查：补丁形式的改动按文件拆开查', async () => {
  const check = styleCheck({ taskId: 'style-check-t2', cwd: tmpdir() })
  const patch = [
    '*** Begin Patch',
    '*** Update File: Script/A.lua',
    '@@',
    '+function M:Tick(dt)',
    '+    local t = {}',
    '+end',
    '*** Update File: Script/B.ts',
    '+const x = {}',
    '*** End Patch',
  ].join('\n')
  const text = await check.before({
    tool: { kind: 'edit', name: 'apply_patch', input: { input: patch }, path: '', paths: [] },
  })
  assert.match(text, /`Script\/A\.lua`/)
  assert.match(text, /`Tick` 每帧都会跑/)
  assert.doesNotMatch(text, /B\.ts/)
})
