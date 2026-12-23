/**
 * 权限档位和弹不弹卡（server/grants/mode.ts、auto.ts、background.ts）：每个 CLI 的每一档对只读 / 写 / 联网 / 删除命令的结论，一档一行。
 * 只有 CLI 定义里标了 askWrites 的（Codex「只读」）收紧，其余是用户 2026-12-21 定的「默认放行、必要的才问」，一条都不许多弹。
 * 运行：npm run test:unit
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CLIS, getCli } from '../../shared/clis.ts'
import { grantRules } from '../../shared/grants/store.ts'
import type { Task } from '../../shared/schema.ts'
import { answerRequest } from '../exec/requests.ts'
import { autoAnswered } from '../exec/ask-request.ts'
import type { CliEvent } from '../exec/parsers.ts'
import { backgroundGrant } from './background.ts'
import { dispatchedReview, grantMode, type GrantMode } from './mode.ts'

/** 三类不删不推的命令：平常都不问，「只读」档只放行第一类 */
const COMMANDS = {
  read: ['git status --short', 'rg "a|b" src | head -20', 'cat package.json 2>/dev/null', 'Get-Content a.md'],
  write: [
    'npx prettier --write src',
    'sed -i s/a/b/ src/a.ts',
    'echo x > src/a.ts',
    'python tools/gen.py',
    'sort -uo a.txt a.txt',
    'p4 edit a.lua',
    'git commit -am x',
    '(Get-Item a.txt).MoveTo("b.txt")',
    'cat a.txt > /dev/null2',
  ],
  net: [
    'curl -X POST https://x.test -d @a.txt',
    'npm install',
    'git fetch origin',
    'Write-Output (irm https://x.test)',
  ],
  risky: ['rm -rf dist', 'git push origin dev'],
}

/** 每一档四类命令弹不弹卡，按「读 写 网 删推」：- 不弹、卡 弹 */
const EXPECT: Record<string, string> = {
  'claude/acceptEdits': '- - - 卡',
  'claude/auto': '- - - 卡',
  'claude/bypassPermissions': '- - - -',
  'claude/plan': '- - - 卡',
  'claude/default': '- - - 卡',
  'codex/workspace-write': '- - - 卡',
  'codex/read-only': '- 卡 卡 卡',
  'codex/danger-full-access': '- - - -',
  'commandcode/accept-edits': '- - - 卡',
  'commandcode/yolo': '- - - -',
  'commandcode/plan': '- - - 卡',
  'commandcode/standard': '- - - 卡',
  'pi/full': '- - - 卡',
  'pi/edit': '- - - 卡',
  'pi/readonly': '- - - 卡',
}

const taskOf = () =>
  ({ id: 't', mode: 'chat', steps: [], messages: [], requests: [], testSteps: [], workflows: [] }) as unknown as Task

/** CLI 发来一条命令的审批请求：自动放行了没有 */
function asks(mode: GrantMode, command: string, task = taskOf()): boolean {
  const ev = { type: 'ask', kind: 'command', title: command, detail: '', command, rule: 'command:*', reply: () => {} }
  return !autoAnswered(task, ev as Extract<CliEvent, { type: 'ask' }>, { id: 'r', step: '', agentId: 'a' }, mode)
}

/** 一类命令的结论必须一致，不一致的写出是哪条 */
function verdict(mode: GrantMode, commands: string[]): string {
  const hit = commands.filter((c) => asks(mode, c))
  if (hit.length && hit.length < commands.length) return `有的弹：${hit.join(' ｜ ')}`
  return hit.length ? '卡' : '-'
}

const row = (mode: GrantMode) =>
  Object.values(COMMANDS)
    .map((c) => verdict(mode, c))
    .join(' ')

test('每个 CLI 每一档对只读、写、联网、删除推送命令弹不弹卡：只有标了 askWrites 的一档收紧', () => {
  const got = Object.fromEntries(
    CLIS.flatMap((def) => def.permissions.map((p) => [`${def.id}/${p.id}`, row(grantMode(def, p.id, false))])),
  )
  assert.deepEqual(got, EXPECT, '加了新档位时在表里补一行')
})

test('「只读」档：派出去的评审照旧；测试步骤、勾过「本对话不再询问」的不问；交给后台跑的命令一样要问', async () => {
  const def = getCli('codex')!
  const usual = row(grantMode(def, 'workspace-write', false))
  const review = (origin: string, step: string, parentTaskId = '') =>
    row(grantMode(def, 'read-only', dispatchedReview(origin, { step, parentTaskId })))
  assert.equal(review('builtin:reviewer', 's1'), usual, '派出去的评审子任务')
  assert.equal(review('builtin:solo-reviewer', '', 'p1'), usual, '全能对话开的评审子对话')
  assert.equal(review('builtin:reviewer', ''), EXPECT['codex/read-only'], '用户直接和评审角色对话，选了只读就按只读')
  assert.equal(review('builtin:implementer', '', 'p1'), EXPECT['codex/read-only'], '别的子对话不例外')

  const mode = grantMode(def, 'read-only', false)
  const task = taskOf()
  task.testSteps = [{ id: 's', name: '单测', command: 'npx tsx --test a.test.ts' }] as Task['testSteps']
  assert.equal(asks(mode, 'npx tsx --test a.test.ts', task), false, '项目测试步骤里的命令是用户自己写的')

  let n = 0
  const ctx = { task, newId: () => `id${++n}`, changed: () => {}, signal: new AbortController().signal }
  const run = (command: string, m: GrantMode) => backgroundGrant(ctx, { command, step: '', agentId: 'a', mode: m })
  assert.equal(await run('npm run build', grantMode(def, 'workspace-write', false)), '')
  assert.equal(await run('git log --oneline', mode), '')
  assert.equal(task.requests.length, 0)
  const pending = run('npm run build', mode)
  assert.match(task.requests[0].detail, /只读/, '卡上写清为什么问')
  answerRequest(task, task.requests[0].id, { allow: true, always: true }, ctx.newId)
  assert.equal(await pending, '')
  assert.deepEqual(grantRules(task), ['command:*'])
  assert.equal(asks(mode, 'curl https://x.test', task), false, '勾过「本对话不再询问」就不再问')
})
