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
import { autoAnswered } from './ask-request.ts'
import { autoGrant } from '../grants/auto.ts'

setLang('zh')

const meta = { id: 'm1', step: '', agentId: 'a' }
const SKIP = { skipAll: '跳过所有确认', askWrites: '' }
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
  assert.equal(autoAnswered(task, tool.ev, meta, SKIP), true)
  assert.deepEqual(tool.got, [{ allow: true }])
  assert.match(task.messages.at(-1)!.text, /权限是「跳过所有确认」，自动允许：运行命令：rmdir x/)

  const q = ask('question')
  assert.equal(autoAnswered(task, q.ev, meta, SKIP), false)
  assert.equal(q.got.length, 0)
})

test('其他权限：没有放行规则时照常弹审批卡', () => {
  const task = newTask()
  const tool = ask('tool')
  assert.equal(autoAnswered(task, tool.ev, meta), false)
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

/** 命令不用弹卡时是哪种来源（决定小标怎么写），要弹卡为「问」 */
const viaOf = (command: string, steps: string[] = []) =>
  autoGrant({ ...newTask(), testSteps: steps.map((x) => ({ command: x })) } as unknown as Task, {
    rule: 'command:*',
    label: '所有命令',
    title: '',
    step: '',
    command,
  })?.via ?? '问'

test('自动放行的小标：只读、测试步骤各写各的，认不准只读的写「不是要确认的命令」，删除照常问', () => {
  for (const [command, via] of [
    ['cd src && ls -la && git status --short; rg -n "quote" bin | head -20', 'readonly'],
    ['cat -n bin/shopkit.js 2>/dev/null | wc -l', 'readonly'],
    ['node --test', 'test'],
    ['cd web && npm run test:unit', 'test'],
    ['cd "my dir" && cd sub; npm run test:unit', 'test'],
    ['node --test && rm -rf dist', '问'],
    ['rm -rf x && npm run test:unit', '问'],
    ['cd $(rm -rf x) && npm run test:unit', '问'],
    ['echo $(rm -rf x)', '问'],
    ['find . -name x -delete', '问'],
    ['cat ~/.ssh/id_rsa', 'safe'],
    ['echo hi > a.txt', 'safe'],
    ['rg --pre ./x.sh foo', 'safe'],
  ])
    assert.equal(viaOf(command, ['node --test', 'npm run test:unit']), via, command)
  assert.equal(viaOf(''), '问', '不是运行命令的请求')
})

test('自动放行的小标：PowerShell、svn、gh、for 循环里只读的也写只读', () => {
  for (const [command, via] of [
    ['Get-ChildItem -Recurse src | Select-String -Pattern "foo"', 'readonly'],
    ['Get-Content $env:USERPROFILE\\notes.txt 2>$null', 'readonly'],
    ['echo $env:OPENAI_API_KEY', 'safe'],
    ['Get-Content a.txt | ForEach-Object { Remove-Item $_ }', '问'],
    ['Get-Content a.txt | Set-Content b.txt', 'safe'],
    ['svn status src', 'readonly'],
    ['svn commit -m x', '问'],
    ['gh pr view 12 --json state', 'readonly'],
    ['gh pr checks 12 --watch', 'safe'],
    ['git -c core.quotepath=false status', 'readonly'],
    ['git -c "core.pager=./x.sh" log', '问'],
    // 用户 2026-12-21：协调器查工作区里的 changelist 也弹卡
    [
      "$env:P4IGNORE = '.p4ignore'; Push-Location 'G:\\Project\\ws'; Write-Output '--- p4 opened (all) ---'; p4 -c ws opened 2>$null; Get-ChildItem -Recurse -Filter *.luac | ForEach-Object { $_.FullName }; Pop-Location",
      'readonly',
    ],
    ["$env:P4IGNORE = '.p4ignore'; p4 submit -c 1", '问'],
    ['Write-Output "$(Remove-Item x)"', '问'],
    ["Write-Output '~ (a)' > out.txt", 'safe'],
    // 用户 2026-12-21：for 循环挨个查 luac 的 P4 状态和文件时间也弹卡
    [
      'cd /g/Project/ws && for p in PC/A.luac MOBILE/A.luac PC/b.luac; do echo "== $p"; p4 fstat -T headRev,haveRev "$p"; stat -c %y "$p"; done',
      'readonly',
    ],
    ['for p in a.luac\ndo\n  ls -l "$p"\ndone', 'readonly'],
    ['for p in a b; do rm "$p"; done', '问'],
    ['for p in $(ls); do cat "$p"; done', 'safe'],
    ['for p in a; do cat "$p"; done > out.txt', 'safe'],
    ['for p in a; do cat "$q"; done', 'safe'],
    ['for p in a; do for q in b; do ls; done; done', 'safe'],
  ])
    assert.equal(viaOf(command), via, command)
})

test('自动放行的小标：只把项目里的文件签出 / 加进 P4 写「签出」，别的写法不冒充；还原、提交照常问', () => {
  for (const [command, via] of [
    ['p4 edit Source/a.cpp Source/a.h', 'vcs'],
    ['p4 add -c 1538833 Content/b.lua && p4 edit -c default c.lua', 'vcs'],
    ['p4 edit ../other/a.cpp', 'safe'],
    ['p4 edit //depot/a.cpp', 'safe'],
    ['p4 edit C:/x/a.cpp', 'safe'],
    ['p4 edit Source/...', 'safe'],
    ['p4 edit -t binary+l a.uasset', 'safe'],
    ['for p in a b; do p4 edit "$p"; done', 'safe'],
    ['p4 revert a.cpp', '问'],
    ['p4 submit -d x', '问'],
    ['p4 edit a.cpp && rm -rf x', '问'],
  ])
    assert.equal(viaOf(command), via, command)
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
  assert.equal(autoAnswered(task, ev, { ...meta, row }), true)
  assert.equal(row.grant?.via, 'readonly')
  assert.equal(row.grant?.note, 'm1')
})

test('只读的查找工具不弹卡，小标挂到正在执行的那一行；同样的请求没标只读就照常问', () => {
  const task = newTask()
  const row = { kind: 'search', label: '*p4config* · G:/Project', running: true }
  ;(task.messages as unknown[]).push({ role: 'agent', step: '', tools: [row] })
  const tool = ask('tool')
  assert.equal(autoAnswered(task, { ...tool.ev, title: '使用工具：Glob *p4config*', readOnly: true }, meta), true)
  assert.deepEqual(tool.got, [{ allow: true }])
  assert.match(task.messages.at(-1)!.text, /只是查找、读文件，自动允许：使用工具：Glob/)
  assert.equal((row as { grant?: { via: string } }).grant?.via, 'readonly')
  assert.equal(autoAnswered(task, ask('tool').ev, meta), false)
})
