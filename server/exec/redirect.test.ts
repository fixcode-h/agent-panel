/**
 * 新消息打断命令的时机：只读命令等自然跑完，会写东西的命令才按短阈值停。运行：npm run test:unit
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readOnlyCommand } from '../../shared/shell/read-only.ts'
import { redirectWait } from './redirect.ts'

test('只读命令：列目录、搜代码、看 git 历史和状态', () => {
  for (const cmd of [
    'ls -la',
    'cat README.md',
    'rg -n "redirect" server/exec',
    'git worktree list',
    'git worktree list --porcelain',
    'git log -p -n 10 -- server/exec',
    'git status --short',
    'git diff HEAD~1',
    'git branch -a',
    'git remote -v',
    'git config --get user.name',
    'git stash list',
    '  git show HEAD --stat  ',
    // 用户 2026-12-17：p4 查询每条都弹授权卡
    'p4 describe -s 1538833',
    'p4 opened -c 1538833',
    'p4 fstat //depot/a.lua',
    'p4 changes -m 5 -s pending',
    'p4 set',
    // 用户 2026-12-21：协调器查工作区里的 changelist 也弹卡
    "$env:P4IGNORE = '.p4ignore'; Push-Location 'G:\\Project\\ws_Dev'; Write-Output '--- p4 opened (all) ---'; p4 opened -a; Pop-Location",
    'P4CLIENT=ws p4 opened',
    'p4 -c ws describe 1',
    'p4 -ztag fstat //depot/a.lua',
    'p4 -c ws -u me changes -s pending -m 20',
    'p4 client -o',
    'p4 change -o 1538833',
    'p4 status',
    'p4 reconcile -n ...',
    'p4 print //depot/a.lua',
    'p4 diff -du a.lua',
    'Get-ChildItem -Recurse -Filter *.luac | Select-Object -First 20 | ForEach-Object { $_.FullName }',
    "Get-ChildItem Content | Where-Object { $_.Name -like '*.luac' } | Measure-Object",
    "Get-ChildItem | Where-Object Name -like '*.uasset'",
    'git -C ../repo status --short',
    'git --no-pager log -n 5',
    'sort -u a.txt | uniq -c',
    'uniq -f 1 a.txt',
    'sort -Property Name',
    'fd -e tsx page web/src',
    'Get-Content (Join-Path docs a.md) | Select-Object -Index (0..5)',
    '(Get-Content a.md | Measure-Object -Line).Lines',
    'git log @{u}..HEAD --oneline',
    'rg std::string src',
    // 这些程序的 -o 不是输出文件：只写匹配部分、「或者」、没进版本管理的文件、按主人找
    'rg -o "id=\\d+" src | sort | uniq -c',
    'grep -o x a.txt',
    'find . -name "*.ts" -o -name "*.tsx"',
    'git ls-files -o --exclude-standard',
    'fd -o me src',
  ])
    assert.equal(readOnlyCommand(cmd), true, cmd)
})

test('会写东西、跑测试、等外部状态的命令不当只读', () => {
  for (const cmd of [
    'sleep 120; gh pr checks 14',
    'npm ci',
    'npm run test:unit',
    'node scripts/e2e.mjs',
    'git commit -m "x"',
    'git push origin dev',
    'git branch -D feat',
    'git tag v1.0.0',
    'git remote add origin https://example.com/x.git',
    'git config user.name x',
    'git worktree add ../wt',
    'git stash',
    'rm -rf node_modules',
    'ls > out.txt',
    'ls && rm -rf build',
    'find . -name "*.log" -delete',
    'sed -i "s/a/b/" file.ts',
    'sudo ls',
    'bash -lc "npm run build"',
    'p4 set P4IGNORE=.p4ignore; p4 describe -s 1538833',
    'p4 edit a.lua',
    'p4 submit -c 1538833',
    'p4 client -i',
    'p4 client -d -o ws',
    'p4 print -o out.txt //depot/a',
    'p4 reconcile ...',
    'p4 sync',
    'p4 diff a.lua',
    'p4 -x args.txt opened',
    'p4 -P secret opened',
    'p4 opened > x.txt',
    "$env:PATH = 'C:\\evil'; p4 opened",
    "$env:P4DIFF = 'calc.exe'; p4 diff -du a.lua",
    'P4EDITOR=vim p4 opened',
    'ForEach-Object { $_.Delete() }',
    'ForEach-Object { Remove-Item $_ }',
    'Where-Object { $x }',
    'git -c core.pager=sh log',
    'git -C ../repo push',
    // 程序只读、参数会写文件或跑别的程序：「只读」权限按这份名单放行（用户 2026-12-23）
    'sort -uo a.txt a.txt',
    'sort -oout.txt a.txt',
    'sort a.txt -o a.txt',
    'tree src -o out.txt',
    'rg -o x src > out.txt',
    'uniq a.txt b.txt',
    'tree -oout.txt',
    'fd -e log -x touch',
    'fd . -X touch',
    'find . -ok touch {} ;',
    'ack --pager=sh x',
    'sort --out=a.txt a.txt',
    'cat a.txt | uniq - b.txt',
    'rg --hostname-bin=sh x',
    'rg --pre ./run.sh x src',
    'svn diff --diff-cmd sh',
    // PowerShell 会先跑参数里的括号和块，还能在结果上调方法、改属性：开头的程序只读不代表整条只读
    'Write-Output (npm install)',
    'Get-Content (Invoke-WebRequest https://x.test -OutFile a.txt)',
    'gci | Sort-Object { Set-Content a.txt x }',
    'Get-ChildItem | Format-Table @{e={npm install}}',
    '(Get-Item a.txt).Delete()',
    '(Get-Item a.txt).IsReadOnly = $true',
    "Write-Output ([IO.File]::WriteAllText('a.txt', 'x'))",
    'gci *.tmp | % Delete',
    '',
  ])
    assert.equal(readOnlyCommand(cmd), false, cmd)
})

test('只读命令还在跑：继续等它自己结束，不马上打断', () => {
  const now = 10_000
  const wait = redirectWait([{ kind: 'run', label: 'git worktree list', startedAt: now - 1000 }], now, {
    command: 8000,
    readOnly: 40_000,
  })
  assert.equal(wait, 39_000)
})

test('会写东西的命令跑了超过阈值：马上停', () => {
  const now = 10_000
  const wait = redirectWait([{ kind: 'run', label: 'npm run test:unit', startedAt: now - 9000 }], now, {
    command: 8000,
    readOnly: 40_000,
  })
  assert.ok(wait !== undefined && wait <= 0)
})

test('只读命令卡住了（超过兜底阈值）：也停', () => {
  const now = 100_000
  const wait = redirectWait([{ kind: 'run', label: 'rg --files .', startedAt: now - 45_000 }], now, {
    command: 8000,
    readOnly: 40_000,
  })
  assert.ok(wait !== undefined && wait < 0)
})

test('只读和会写东西的命令同时在跑：按最先到期的那个停', () => {
  const now = 10_000
  const wait = redirectWait(
    [
      { kind: 'run', label: 'git log -p -n 10', startedAt: now - 5000 },
      { kind: 'run', label: 'npm ci', startedAt: now - 9000 },
    ],
    now,
    { command: 8000, readOnly: 40_000 },
  )
  assert.ok(wait !== undefined && wait <= 0)
})

test('没有命令在跑（读文件、改文件）：不用计时', () => {
  assert.equal(
    redirectWait([{ kind: 'read', label: 'README.md', startedAt: 0 }], 10_000, { command: 8000, readOnly: 40_000 }),
    undefined,
  )
  assert.equal(redirectWait([], 10_000, { command: 8000, readOnly: 40_000 }), undefined)
})
