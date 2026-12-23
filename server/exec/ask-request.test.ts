/**
 * CLI 发来的确认请求什么时候由面板直接允许：命中这个对话的放行规则，或者权限是「跳过所有确认」这类一档
 * （CLI 定义里标了 autoAllow）。用户选了跳过所有确认，Claude Code 删除工作目录这类自带安全检查仍会发确认，
 * 以前原样弹给用户。运行：npm run test:unit
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setLang } from '../../shared/i18n.ts'
import { getCli } from '../../shared/clis.ts'
import type { Task } from '../../shared/schema.ts'
import { autoAllowed } from './ask-request.ts'
import { safeCommand } from '../grants/auto.ts'

setLang('zh')

const meta = { id: 'm1', step: '', agentId: 'a' }
const newTask = () => ({ id: 't', messages: [], grants: { rules: [] }, workflows: [] }) as unknown as Task
const ask = (kind: 'tool' | 'question') => {
  const got: { allow: boolean }[] = []
  return {
    got,
    ev: { type: 'ask', kind, title: '运行命令：rmdir x', detail: '', reply: (r: any) => got.push(r) } as any,
  }
}

test('跳过所有确认：CLI 仍发来的确认直接允许并留一行说明，提问照常弹出', () => {
  const task = newTask()
  const tool = ask('tool')
  assert.equal(autoAllowed(task, tool.ev, meta, '跳过所有确认'), true)
  assert.deepEqual(tool.got, [{ allow: true }])
  assert.match(task.messages.at(-1)!.text, /权限是「跳过所有确认」，自动允许：运行命令：rmdir x/)

  const q = ask('question')
  assert.equal(autoAllowed(task, q.ev, meta, '跳过所有确认'), false)
  assert.equal(q.got.length, 0)
})

test('其他权限：没有放行规则时照常弹审批卡', () => {
  const task = newTask()
  const tool = ask('tool')
  assert.equal(autoAllowed(task, tool.ev, meta), false)
  assert.equal(tool.got.length, 0)
  assert.equal(task.messages.length, 0)
})

test('只有不确认的那一档标了 autoAllow', () => {
  const on = (cli: string) =>
    getCli(cli)!
      .permissions.filter((p) => p.autoAllow)
      .map((p) => p.id)
  assert.deepEqual(on('claude'), ['bypassPermissions'])
  assert.deepEqual(on('codex'), ['danger-full-access'])
  assert.deepEqual(on('commandcode'), ['yolo'])
})

test('只读的复合命令、项目测试步骤命令不用人点；藏得下别的命令的照常问', () => {
  const task = { testSteps: [{ command: 'node --test' }] } as unknown as Pick<Task, 'testSteps'>
  const cmd = (command: string) => safeCommand(task, { kind: 'command', command })
  assert.equal(cmd('cd src && ls -la && git status --short; rg -n "quote" bin | head -20'), 'readonly')
  assert.equal(cmd('cat -n bin/shopkit.js 2>/dev/null | wc -l'), 'readonly')
  assert.equal(cmd('node --test'), 'test')
  assert.equal(cmd('node --test && rm -rf dist'), '')
  assert.equal(cmd('ls && rm -rf dist'), '')
  assert.equal(cmd('echo $(rm -rf x)'), '')
  assert.equal(cmd('cat ~/.ssh/id_rsa'), '')
  assert.equal(cmd('echo hi > a.txt'), '')
  assert.equal(cmd('find . -name x -delete'), '')
  assert.equal(cmd('rg --pre ./x.sh foo'), '')
  assert.equal(safeCommand(task, { kind: 'file', command: 'ls' }), '')
})

test('测试步骤前面只多了换目录也认；PowerShell 的只读命令和读环境变量不用人点', () => {
  const task = { testSteps: [{ command: 'npm run test:unit' }] } as unknown as Pick<Task, 'testSteps'>
  const cmd = (command: string) => safeCommand(task, { kind: 'command', command })
  assert.equal(cmd('cd web && npm run test:unit'), 'test')
  assert.equal(cmd('cd "my dir" && cd sub; npm run test:unit'), 'test')
  assert.equal(cmd('rm -rf x && npm run test:unit'), '')
  assert.equal(cmd('cd $(rm -rf x) && npm run test:unit'), '')
  assert.equal(cmd('Get-ChildItem -Recurse src | Select-String -Pattern "foo"'), 'readonly')
  assert.equal(cmd('Get-Content $env:USERPROFILE\\notes.txt 2>$null'), 'readonly')
  assert.equal(cmd('echo $env:OPENAI_API_KEY'), '')
  assert.equal(cmd('Get-Content a.txt | ForEach-Object { Remove-Item $_ }'), '')
  assert.equal(cmd('Get-Content a.txt | Set-Content b.txt'), '')
  assert.equal(cmd('svn status src'), 'readonly')
  assert.equal(cmd('svn commit -m x'), '')
  assert.equal(cmd('gh pr view 12 --json state'), 'readonly')
  assert.equal(cmd('gh pr checks 12 --watch'), '')
  assert.equal(cmd('gh pr merge 12'), '')
  // 用户 2026-12-21：协调器查工作区里的 changelist 也弹卡
  assert.equal(
    cmd(
      "$env:P4IGNORE = '.p4ignore'; Push-Location 'G:\\Project\\ws'; Write-Output '--- p4 opened (all) ---'; p4 -c ws opened 2>$null; Get-ChildItem -Recurse -Filter *.luac | ForEach-Object { $_.FullName }; Pop-Location",
    ),
    'readonly',
  )
  assert.equal(cmd("$env:P4IGNORE = '.p4ignore'; p4 submit -c 1"), '')
  assert.equal(cmd('Write-Output "$(Remove-Item x)"'), '')
  assert.equal(cmd("Write-Output '~ (a)' > out.txt"), '')
  // 用户 2026-12-21：for 循环挨个查 luac 的 P4 状态和文件时间也弹卡
  assert.equal(
    cmd(
      'cd /g/Project/ws && for p in PC/A.luac MOBILE/A.luac PC/b.luac; do echo "== $p"; p4 fstat -T headRev,haveRev "$p"; stat -c %y "$p"; done',
    ),
    'readonly',
  )
  assert.equal(cmd('for p in a.luac\ndo\n  ls -l "$p"\ndone'), 'readonly')
  assert.equal(cmd('for p in a b; do p4 edit "$p"; done'), '', '摊平后路径是占位词，签出照常问')
  assert.equal(cmd('for p in a b; do rm "$p"; done'), '')
  assert.equal(cmd('for p in ~/.ssh/id_rsa; do cat "$p"; done'), '')
  assert.equal(cmd('for p in $(ls); do cat "$p"; done'), '')
  assert.equal(cmd('for p in a; do cat "$p"; done > out.txt'), '')
  assert.equal(cmd('for p in a; do cat "$q"; done'), '', '循环体里用了别的变量')
  assert.equal(cmd('for p in a; do for q in b; do ls; done; done'), '')
})

test('只把项目里的文件签出 / 加进 P4 的命令不用人点，其余 p4 写操作照常问', () => {
  const task = { testSteps: [] } as unknown as Pick<Task, 'testSteps'>
  const cmd = (command: string) => safeCommand(task, { kind: 'command', command })
  assert.equal(cmd('p4 edit Source/a.cpp Source/a.h'), 'vcs')
  assert.equal(cmd('p4 add -c 1538833 Content/b.lua && p4 edit -c default c.lua'), 'vcs')
  assert.equal(cmd('p4 edit ../other/a.cpp'), '')
  assert.equal(cmd('p4 edit //depot/a.cpp'), '')
  assert.equal(cmd('p4 edit C:/x/a.cpp'), '')
  assert.equal(cmd('p4 edit Source/...'), '')
  assert.equal(cmd('p4 edit -t binary+l a.uasset'), '')
  assert.equal(cmd('p4 edit'), '')
  assert.equal(cmd('p4 revert a.cpp'), '')
  assert.equal(cmd('p4 submit -d x'), '')
  assert.equal(cmd('p4 edit a.cpp && rm -rf x'), '')
})

test('请求带了工具调用编号：放行小标直接挂到那张卡片上', () => {
  const task = newTask()
  const row = { kind: 'run', label: '别的显示名', detail: '' } as any
  const got: any[] = []
  const ev = {
    type: 'ask',
    kind: 'command',
    title: '运行命令：ls',
    detail: '',
    command: 'ls',
    reply: (r: any) => got.push(r),
  } as any
  assert.equal(autoAllowed(task, ev, { ...meta, row }), true)
  assert.equal(row.grant?.via, 'readonly')
  assert.equal(row.grant?.note, 'm1')
})

test('只读的查找工具不弹卡，小标挂到正在执行的那一行；同样的请求没标只读就照常问', () => {
  const task = newTask()
  const row = { kind: 'search', label: '*p4config* · G:/Project', running: true }
  ;(task.messages as unknown[]).push({ role: 'agent', step: '', tools: [row] })
  const tool = ask('tool')
  assert.equal(autoAllowed(task, { ...tool.ev, title: '使用工具：Glob *p4config*', readOnly: true }, meta), true)
  assert.deepEqual(tool.got, [{ allow: true }])
  assert.match(task.messages.at(-1)!.text, /只是查找、读文件，自动允许：使用工具：Glob/)
  assert.equal((row as { grant?: { via: string } }).grant?.via, 'readonly')
  assert.equal(autoAllowed(task, ask('tool').ev, meta), false)
})
