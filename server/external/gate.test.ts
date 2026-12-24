/**
 * 「外面能做什么」那张表对一次调用怎么起作用（ADR 0114）：写错一行就是没同意也执行了，或者问过又问。
 * 运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { PermLevel } from '../../shared/mounts/meta.ts'
import type { ElicitResult } from '../plugins/mcp-endpoint/elicit.ts'

const data = mkdtempSync(path.join(tmpdir(), 'ap-gate-'))
process.on('exit', () => rmSync(data, { recursive: true, force: true }))
process.env.AGENT_PANEL_DATA = data
const { openGate } = await import('./gate.ts')
const { popupOf } = await import('./ask.ts')

const YES: ElicitResult = { how: 'accept', ms: 3000 }
const NO: ElicitResult = { how: 'decline', ms: 3000 }

const LEVELS: Record<string, PermLevel> = {
  'ue.read': 'allow',
  'ue.edit': 'ask',
  'ue.exec': 'ask',
  'ue.python': 'deny',
}

/** 弹出来的都记下，按 answers 依次回答；没写的当用户点了不同意 */
function setup(perms: string[], what = '改一个资产', answers: ElicitResult[] = []) {
  const shown: string[] = []
  const popup = async (message: string) => {
    shown.push(message)
    return answers.shift() ?? NO
  }
  const gate = openGate({
    perms,
    owner: 'ue',
    what,
    cliName: 'Codex',
    popup,
    project: '示例',
    level: (id) => LEVELS[id] ?? 'ask',
    label: (id) => (LEVELS[id] ? `行 ${id}` : id),
  })
  return { shown, gate, confirm: gate.confirm(popup) }
}

test('开头按这次的权限行取最严的：直接做不弹，先问弹一次，不许不弹也不执行', async () => {
  const free = setup(['ue.read'])
  assert.deepEqual(await free.gate.before(), { ok: true })
  assert.equal(free.shown.length, 0)

  const ask = setup(['ue.read', 'ue.edit'], '保存 3 个资产', [YES])
  assert.deepEqual(await ask.gate.before(), { ok: true })
  assert.equal(ask.shown.length, 1)
  assert.match(ask.shown[0]!, /保存 3 个资产\n项目：示例\n100 秒内没点就不执行/)

  const no = setup(['ue.edit', 'ue.python'], '跑一段代码', [YES])
  const r = await no.gate.before()
  assert.equal(r.ok, false)
  assert.match(!r.ok ? r.text : '', /「行 ue\.python」在面板里设成了不许/)
  assert.equal(no.shown.length, 0)

  // 工具没说归哪一行（算错了、插件写漏了）：不能当成不用问
  assert.equal((await setup([]).gate.before()).ok, false)
})

test('执行中工具自己要确认：按问没问过、那一行是哪一档、写没写 must 决定弹不弹', async () => {
  const rows: [string, string[], Parameters<ReturnType<typeof setup>['confirm']>[0], boolean, number][] = [
    ['开头已经为这一行问过', ['ue.edit'], { title: '保存', perm: 'edit' }, true, 0],
    ['问过的又写了 must', ['ue.edit'], { title: '保存', perm: 'edit', must: true }, true, 0],
    ['那一行是不许', ['ue.read'], { title: '跑 Python', perm: 'python', must: true }, false, 0],
    ['直接做', ['ue.exec'], { title: '看一眼', perm: 'read' }, true, 0],
    ['直接做但写了 must', ['ue.exec'], { title: '看一眼', perm: 'read', must: true }, false, 1],
    ['先问、开头没问过这一行', ['ue.edit'], { title: '执行', perm: 'exec' }, false, 1],
    ['没写归哪一行', ['ue.edit'], { title: '盖掉别人的改动' }, false, 1],
    ['开头的窗口里已经写着这条命令', ['ue.exec'], { title: '执行危险命令', command: 'quit' }, true, 0],
    ['只是名字里带着这几个字', ['ue.exec'], { title: '执行危险命令', command: 'qui' }, false, 1],
    // 正文里提到开头写过的东西不算：说的是另一件事（删的资源里有用户手动改的，路径开头也写着）
    ['正文第一行开头写过', ['ue.exec'], { title: '里面有你手动改的', detail: 'quit\n删了找不回来' }, false, 1],
  ]
  for (const [name, perms, req, allow, popups] of rows) {
    const x = setup(perms, '执行控制台命令：quit', perms[0] === 'ue.read' ? [] : [YES])
    assert.equal((await x.gate.before()).ok, true, name)
    const before = x.shown.length
    assert.equal((await x.confirm(req)).allow, allow, name)
    assert.equal(x.shown.length - before, popups, name)
  }
})

test('执行中同意过的那一行不再问，别的行照样问；同时要确认几次只弹一个窗口', async () => {
  const x = setup(['ue.read'], '跑宏', [YES, NO])
  const save = { title: '保存', perm: 'edit' }
  const both = await Promise.all([x.confirm(save), x.confirm(save)])
  assert.deepEqual([both.map((r) => r.allow), x.shown.length], [[true, true], 1])
  assert.equal((await x.confirm(save)).allow, true)
  assert.equal(x.shown.length, 1)
  assert.equal((await x.confirm({ title: '执行', perm: 'exec' })).allow, false)
  assert.equal(x.shown.length, 2)
})

test('没同意的几种回的话不一样：弹不出来要让用户去改表，按 Esc 是没同意', async () => {
  const say = async (r: ElicitResult) => {
    const got = await setup(['ue.edit'], '改', [r]).gate.before()
    return got.ok ? '' : got.text
  }
  // 人不可能半秒内点完：claude -p、codex exec 就是这样回的
  assert.match(await say({ how: 'cancel', ms: 40 }), /Codex 现在弹不出确认窗口.*「行 ue\.edit」改成直接做/)
  assert.match(await say({ how: 'decline', ms: 40 }), /弹不出确认窗口/)
  // Codex 从不询问又开着完全访问：窗口没出来，它自己 1 毫秒就回同意，不能当成用户点的
  assert.match(await say({ how: 'accept', ms: 1 }), /弹不出确认窗口/)
  assert.match(await say({ how: 'cancel', ms: 2000 }), /^用户没有同意/)
  assert.match(await say({ how: 'timeout' }), /等了 100 秒用户没有确认/)
  assert.match(await say({ how: 'gone' }), /连接断了/)
})

test('同一个会话一次只弹一个：排着的到点就不弹了，前一个点完再弹下一个', async () => {
  let answer = (_r: ElicitResult) => {}
  let opened = 0
  const elicit = () => {
    opened++
    return new Promise<ElicitResult>((r) => (answer = r))
  }
  const s = { id: 'ext-codex-1' }
  const o = { timeoutMs: 1000 }
  const first = popupOf(s, elicit)('一', o)
  await new Promise((r) => setTimeout(r, 5))
  const gate = openGate({
    perms: ['ue.edit'],
    owner: 'ue',
    what: '改',
    cliName: 'Codex',
    popup: popupOf(s, elicit, { left: () => 20 }),
    level: () => 'ask',
    label: (id) => id,
  })
  const late = await gate.before()
  assert.match(late.ok ? '' : late.text, /前面还有一个确认窗口没点/)
  // 别的会话不用等它
  const other = popupOf({ id: 'ext-codex-2' }, async () => YES)('二', o)
  assert.deepEqual(await other, YES)
  const next = popupOf(s, elicit)('三', o)
  await new Promise((r) => setTimeout(r, 5))
  assert.equal(opened, 1)
  answer(NO)
  assert.deepEqual(await first, NO)
  await new Promise((r) => setTimeout(r, 5))
  assert.equal(opened, 2)
  answer(YES)
  assert.deepEqual(await next, YES)
})
