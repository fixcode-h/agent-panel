/**
 * 改完自动校验（ADR 0086）：一批改动怎么记、怎么取；replaces 按真实命令样本认；只推报错、没报错不打扰。运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { CustomTool } from '../../custom-tools/schema.ts'
import { customToolFor, customToolSigs } from '../../custom-tools/match.ts'
import { draftProblems } from '../../custom-tools/expand.ts'
import { newBatch, noteEdits, takeBatch } from './batch.ts'
import { verifyNote, type VerifyOutput } from './text.ts'
import type { VerifyRun } from './types.ts'

const luaCheck = CustomTool.parse({
  id: 'lua-check',
  name: 'Lua 检查',
  run: { command: 'python tools/lua_check.py {{file}}' },
  params: [{ name: 'file', type: 'path', required: true }],
  effect: 'read',
  role: { kind: 'verify', paths: ['**/*.lua'], replaces: ['luac', 'luacheck.exe'] },
})
const ubtTool = CustomTool.parse({
  id: 'ue-build',
  name: '编译',
  run: { command: 'tools/build.bat {{target}}' },
  params: [{ name: 'target', required: true }],
  role: { kind: 'build' },
})
const exportTables = CustomTool.parse({
  id: 'export-tables',
  name: '导表',
  run: { command: 'python tools/export_tables.py' },
})
const entries = [luaCheck, ubtTool, exportTables].map((tool) => ({ scope: 'project' as const, file: '', tool }))
const sigs = customToolSigs(entries)
test('一批改动：只记对得上 paths 的，同一个文件记一次，取走后清空（同批不重复跑）', () => {
  const b = newBatch()
  const targets = [{ id: 'lua-check', paths: ['**/*.lua'] }]
  assert.equal(noteEdits(b, ['Content/Script/UI/Bag.lua', 'Source/Bag.cpp'], targets), 1)
  assert.equal(noteEdits(b, ['Content\\Script\\UI\\Bag.lua', './Content/Script/Shop.lua'], targets), 1)
  assert.deepEqual(takeBatch(b), [
    { tool: 'lua-check', files: ['Content/Script/UI/Bag.lua', 'Content/Script/Shop.lua'] },
  ])
  assert.deepEqual(takeBatch(b), [], '取走后再取是空的')
})

test('顶替的程序按真实命令样本认：luac、带路径和 .exe 的、自建工具自己的脚本，提醒改用自建工具靠它', () => {
  const hit = (cmd: string) => customToolFor(cmd, sigs)?.id
  assert.equal(hit('luac -p Content/Script/UI/Bag.lua'), 'lua-check')
  assert.equal(hit('"C:/Tools/Lua/luac.exe" -p Bag.lua'), 'lua-check')
  assert.equal(hit('luacheck.exe Content/Script/Shop.lua'), 'lua-check')
  assert.equal(hit('python tools/lua_check.py Content/Script/Shop.lua'), 'lua-check')
  assert.equal(hit('cd Content && luac -p a.lua'), 'lua-check')
  assert.equal(hit('python tools/export_tables.py Item'), 'export-tables')
  assert.equal(hit('rg luacheckrc'), undefined)
})

const out = (over: Partial<VerifyRun>, errors: VerifyOutput['errors'] = [], tail: string[] = []): VerifyOutput => ({
  run: {
    tool: 'lua-check',
    name: 'Lua 检查',
    files: ['Shop.lua'],
    outcome: 'ok',
    errors: errors.length,
    ms: 120,
    ...over,
  },
  errors,
  tail,
})

test('只推报错：通过时什么都不说；报错、超时、起不来都写清楚怎么办', () => {
  assert.equal(verifyNote([out({})]), '', '没报错不打扰')
  const errs = verifyNote([out({ outcome: 'errors' }, [{ file: 'Shop.lua', line: 42, msg: "'end' expected" }])])
  assert.match(errs, /Shop\.lua:42: 'end' expected/)
  assert.match(errs, /1 处报错，先改好再继续/)
  assert.match(verifyNote([out({ outcome: 'timeout', note: '限时 45 秒' })]), /超过限时.*还没校验完/)
  const spawn = verifyNote([out({ outcome: 'spawn', note: 'spawn python ENOENT' })])
  assert.match(spawn, /没跑起来：spawn python ENOENT/)
  assert.match(spawn, /不是你的代码/)
  assert.match(verifyNote([out({ outcome: 'failed' }, [], ['luac: bad'])]), /没通过.*\n.*luac: bad/)
  // 校验工具必须只读、写 paths
  assert.ok(draftProblems({ ...luaCheck, effect: 'write' }).some((p) => p.includes('要是只读的')))
  assert.ok(
    draftProblems({ ...luaCheck, role: { ...luaCheck.role!, paths: [] } }).some((p) => p.includes('role.paths')),
  )
})
