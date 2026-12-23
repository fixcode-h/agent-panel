/**
 * 工具网关的纯逻辑（ADR 0084）：命令类别、认调用、归哪个能力、统计口径。运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { parseCommand } from './commands.ts'
import { classifyCall, readOnlyCall, splitMcpName } from './classify.ts'
import { capabilityOf } from '../capability-router/capabilities.ts'
import { filterCalls, gatewayStats, isSerial } from './stats.ts'
import { HooksData } from '../hooks/defs.ts'
import { GatewaySettings, type CallRecord } from './types.ts'

test('命令类别：真实命令样本（含 Windows 写法、外壳、npx），多段的段数照实算', () => {
  const cases: [string, string | undefined, number][] = [
    // 搜索
    ['rg -n "OnSellAll" Content/Script', 'search', 1],
    ['grep -rn TODO src', 'search', 1],
    ['git grep -n BagPanel -- Source', 'search', 1],
    ['find . -name "*.lua"', 'search', 1],
    ['find . -iname bag*.h', 'search', 1],
    ['findstr /s /n OnSellAll *.lua', 'search', 1],
    ['cmd /c "findstr /s /i BagPanel *.h"', 'search', 1],
    ['powershell -NoProfile -Command "Select-String -Path src\\*.lua -Pattern \'Sell\'"', 'search', 1],
    ['Get-ChildItem -Recurse -Filter *.lua', 'search', 1],
    ['dir /s /b *.uasset', 'search', 1],
    ['bash -lc \'rg -l "x" web\'', 'search', 1],
    ['fd -e lua Bag', 'search', 1],
    // 不算搜索：find 不按名字找、只列目录
    ['find . -type f -newer a.txt', undefined, 1],
    ['ls -la', 'read', 1],
    // 检查
    ['luac -p Content/Script/UI/Bag.lua', 'lint', 1],
    ['npx eslint src', 'lint', 1],
    ['npm run lint', 'lint', 1],
    ['luacheck Content/Script', 'lint', 1],
    // 测试
    ['npm test', 'test', 1],
    ['npm run test:unit', 'test', 1],
    ['python -m pytest tests', 'test', 1],
    ['dotnet test', 'test', 1],
    ['go test ./...', 'test', 1],
    [
      '"D:/UE/Engine/Binaries/Win64/UnrealEditor-Cmd.exe" Shop.uproject -ExecCmds="Automation RunTests Shop"',
      'test',
      1,
    ],
    // 编译
    ['& "D:/Program Files/UE_5.4/Engine/Build/BatchFiles/Build.bat" ShopEditor Win64 Development', 'build', 1],
    [
      '"G:/UE/Engine/Build/BatchFiles/Build.bat" ShopEditor Win64 Development -Project=G:/Shop/Shop.uproject',
      'build',
      1,
    ],
    ['UnrealBuildTool.exe ShopEditor Win64 Development', 'build', 1],
    ['msbuild Shop.sln /p:Configuration=Development', 'build', 1],
    ['dotnet build', 'build', 1],
    ['cmake --build build', 'build', 1],
    ['npm run build', 'build', 1],
    // 版本管理
    ['git status --short', 'vcs', 1],
    ['p4 edit Source/Shop/Bag.cpp', 'vcs', 1],
    ['svn update', 'vcs', 1],
    // 长命令
    ['npm ci', 'long', 1],
    ['npm run dev', 'long', 1],
    ['docker build .', 'long', 1],
    // 多段：管道、&&、;
    ['rg foo | head -20', 'search', 2],
    ['cd web && rg foo', 'search', 2],
    ['git add -A; git commit -m x', 'vcs', 2],
    // 读文件
    ['cat Content/UI/WBP_Bag.uasset', 'read', 1],
    ['Get-Content a.txt', 'read', 1],
    // 拿不准不归类
    ['node scripts/x.mjs', undefined, 1],
    ['echo hi', undefined, 1],
  ]
  for (const [cmd, cat, segs] of cases) {
    const p = parseCommand(cmd)
    assert.equal(p.category, cat, cmd)
    assert.equal(p.segments, segs, cmd)
  }
  assert.equal(parseCommand('& "D:/Program Files/UE/Engine/Build/BatchFiles/Build.bat" X').program, 'build')
  assert.equal(parseCommand('python -m pytest').program, 'pytest')
  // heredoc 正文里的命令不算段
  assert.equal(parseCommand("cat > a.md <<'EOF'\nrg foo | head\nEOF").segments, 1)
})

const tool = (
  kind: 'shell' | 'edit' | 'read' | 'panel' | 'any',
  name: string,
  input: Record<string, unknown>,
  panel = '',
) => ({
  kind,
  name,
  input,
  path: String(input.file_path ?? ''),
  paths: [],
  panel,
})
const ctx = { customTools: [{ id: 'export-tables', name: '导表', sigs: ['export_tables.py'] }] }
const cli = { cli: 'claude', spec: { searchTools: ['Grep', 'Glob'] } }

test('认调用和归哪个能力：搜索、外部查找工具归查找，自建工具、luac 归校验，读资源、UE 编译各归其位', () => {
  const cap = (t: ReturnType<typeof tool>, c = ctx) => capabilityOf(classifyCall(t, cli), c)
  const bash = (command: string, c = ctx) => cap(tool('shell', 'Bash', { command }), c)
  assert.equal(bash('rg -n "OnSellAll" Content/Script'), 'find')
  assert.equal(bash('rg foo | head'), 'find')
  assert.equal(cap(tool('read', 'Grep', { pattern: 'x' })), 'find')
  assert.equal(cap(tool('panel', 'mcp__panel__find', {}, 'find')), 'find')
  assert.equal(cap(tool('read', 'Read', { file_path: 'a.lua' })), undefined)
  // 外部查找工具：mcp__ 写法和调用方认出的裸名字
  assert.deepEqual(splitMcpName('mcp__ue_vs__search_symbols'), { server: 'ue_vs', tool: 'search_symbols' })
  assert.equal(cap(tool('any', 'mcp__idea__lua_code', { action: 'search' })), 'find')
  const bare = classifyCall(tool('any', 'lua_code', {}), {
    ...cli,
    resolveMcp: () => ({ server: 'idea', tool: 'lua_code' }),
  })
  assert.equal(bare.kind, 'mcp')
  assert.equal(classifyCall(tool('any', 'whatever', {}), cli).kind, 'other')
  // 和自建工具同一个程序；luac 没有对应的自建工具也算校验
  assert.equal(bash('python tools/export_tables.py Item'), 'verify')
  assert.equal(bash('luac -p a.lua', { customTools: [] }), 'verify')
  // role=build 的自建工具和 UE 编译归改动生效；npm run build 不算
  const build = { customTools: [{ id: 'ue-build', name: '编译', sigs: ['make_game'], role: 'build' as const }] }
  assert.equal(bash('tools/make_game.bat Shop', build), 'apply')
  assert.equal(
    cap(
      tool('shell', 'PowerShell', {
        command: '& "D:/UE/Engine/Build/BatchFiles/Build.bat" ShopEditor Win64 Development',
      }),
    ),
    'apply',
  )
  assert.equal(bash('npm run build'), undefined)
  // 读资源
  assert.equal(cap(tool('read', 'Read', { file_path: 'Content/UI/WBP_Bag.uasset' })), 'read-asset')
  assert.equal(bash('cat Maps/Main.umap'), 'read-asset')
  // 只读：读文件、搜索命令、面板查找；改文件、编译不算
  assert.ok(readOnlyCall(classifyCall(tool('read', 'Read', {}), cli)))
  assert.ok(readOnlyCall(classifyCall(tool('shell', 'Bash', { command: 'rg x' }), cli)))
  assert.ok(!readOnlyCall(classifyCall(tool('shell', 'Bash', { command: 'npm test' }), cli)))
  assert.ok(!readOnlyCall(classifyCall(tool('edit', 'Edit', {}), cli)))
})

const rec = (over: Partial<CallRecord>): CallRecord => ({
  id: Math.random().toString(36).slice(2),
  at: 0,
  projectId: 'p',
  taskId: 't',
  taskTitle: 'T',
  turn: 'u',
  cli: 'claude',
  tool: 'Read',
  kind: 'read',
  summary: '',
  input: '{}',
  decision: 'pass',
  ms: 0.1,
  ...over,
})

test('统计口径：各决定数、本可以并行（同一轮、上一个只读执行完才发）、推技能字数、网关耗时分位', () => {
  // 本可以并行
  const a = rec({ at: 1000, durMs: 50, readOnly: true })
  assert.ok(isSerial(a, rec({ at: 1100, readOnly: true })), '上一个结束后才发：串行')
  assert.ok(!isSerial(a, rec({ at: 1020, readOnly: true })), '上一个还没结束就发了：一起发的')
  assert.ok(!isSerial(a, rec({ at: 1100, readOnly: true, turn: 'v' })), '不同轮不比')
  assert.ok(!isSerial({ ...a, readOnly: false }, rec({ at: 1100, readOnly: true })), '中间是改文件、跑命令不算')
  assert.ok(!isSerial({ ...a, durMs: undefined }, rec({ at: 1100, readOnly: true })), '没收到工具后不算')

  const list = [
    rec({ at: 9, decision: 'deny', ms: 0.5, tool: 'Bash', summary: 'git push' }),
    rec({ at: 8, capability: 'find', ms: 0.2 }),
    rec({
      at: 7,
      serial: true,
      readOnly: true,
      skills: [{ skill: 'lua-code-style', chars: 2400, tokens: 1700 }],
      ms: 0.1,
    }),
    rec({ at: 6, error: 'boom', ms: 0.3, hookMs: 4 }),
  ]
  const s = gatewayStats(list, 200)
  assert.equal(s.total, 4)
  assert.equal(s.byDecision.deny, 1)
  assert.equal(s.byDecision.pass, 3)
  assert.equal(s.serial, 1)
  assert.equal(s.skills.tokens, 1700)
  assert.equal(s.skills.byTask[0].chars, 2400)
  assert.equal(s.errors, 1)
  assert.equal(s.ms.max, 0.5)
  assert.equal(s.ms.median, 0.2)
  assert.equal(s.ms.slowest?.summary, 'git push')
  assert.equal(s.ms.hook.median, 4)
  assert.equal(gatewayStats(list, 2).total, 2, '只取最近 N 条')
  // 筛选：搜索不分大小写
  assert.equal(filterCalls(list, { capability: 'find' }).total, 1)
  assert.equal(filterCalls(list, { q: 'GIT PUSH' }).total, 1)
  assert.equal(filterCalls(list, { decision: 'deny', limit: 1 }).items.length, 1)
})

test('旧设置照常读：改道（enforce）和按项目单独设的读成开着，关掉的还是关着', () => {
  assert.deepEqual(GatewaySettings.parse({ mode: 'enforce', mcpProxy: false, projects: { p1: 'enforce' } }), {
    mode: 'observe',
    mcpProxy: false,
  })
  assert.equal(GatewaySettings.parse({ mode: 'off' }).mode, 'off')
  // 网关这一段读不出来不能连累整份钩子设置
  assert.equal(HooksData.parse({ tier: 'strict', gateway: { mode: 'enforce' } }).tier, 'strict')
})
