/**
 * 用户放行（ADR 0070）：门禁拦下时记下拦了什么，用户在卡片上同意后同一个门禁放行一次。运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { addGrant, grantRules } from '../../shared/grants/store.ts'
import { setLang } from '../../shared/i18n.ts'

process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'agent-panel-overrides-'))

const { gateDeny, overrideRequest, targetOf } = await import('./overrides.ts')
const { updateSettings } = await import('../settings.ts')
// settings.ts 带起 server/lang.ts，界面语言跟着这台机器走；下面按中文核对
setLang('zh')
const { replies } = await import('../exec/panel-requests.ts')
const { autoGrant } = await import('../grants/auto.ts')
type Task = import('../../shared/schema.ts').Task

const ctxOf = (id: string) => {
  const task = { id, requests: [] } as unknown as Task
  let n = 0
  return { task, signal: new AbortController().signal, newId: () => `${id}-r${++n}`, changed: () => {} }
}

const shell = (command: string) => ({
  tool: { kind: 'shell' as const, name: 'Bash', input: { command }, path: '', paths: [] },
})

test('没放行时：原因后面附上请用户放行的提示，门禁名写在里面', () => {
  const deny = gateDeny({ id: 't1' }, 'danger-guard', '危险命令守卫', 'rm -rf /', '【面板】会递归删除整个目录')
  assert.match(deny, /^【面板】会递归删除整个目录/)
  assert.match(deny, /request_override/)
  assert.match(deny, /"danger-guard"/)
  // 没拦（原因是空串）就不附提示
  assert.equal(gateDeny({ id: 't1' }, 'danger-guard', '危险命令守卫', '', ''), '')
})

test('用户在卡片上同意后放行一次，卡片上是面板记下的操作，用掉就没了', async () => {
  const ctx = ctxOf('t2')
  gateDeny({ id: 't2' }, 'danger-guard', '危险命令守卫', targetOf(shell('rm -rf build')), '【面板】会递归删除整个项目')
  const p = overrideRequest(ctx, { gate: 'danger-guard', reason: '用户说：直接删掉 build 目录' })
  const req = ctx.task.requests[0]
  assert.equal(req.purpose, 'override')
  assert.equal(req.title, 'Agent 请求放行：rm -rf build', '标题写明是哪一个：子对话授权行、点完后的记录都只显示标题')
  assert.match(req.detail, /危险命令守卫.*\nrm -rf build/)
  assert.match(req.detail, /直接删掉 build 目录/)
  replies.get(req.id)!({ allow: true })
  const r = await p
  assert.equal(r.ok, true)
  assert.equal(gateDeny({ id: 't2' }, 'danger-guard', '危险命令守卫', 'rm -rf build', '【面板】会递归删除整个项目'), '')
  // 门禁放行的那条命令，CLI 自己的权限确认紧跟着来时不再弹第二张卡；只认那一条、只认一次
  const auto = (command: string) =>
    autoGrant(
      { id: 't2', mode: 'chat', workflowId: '', workflows: [], testSteps: [] },
      { rule: '', label: '', title: command, step: '', command },
    )
  assert.equal(auto('rm -rf dist'), undefined)
  assert.equal(auto('rm -rf build')?.via, 'user')
  assert.equal(auto('rm -rf build'), undefined)
  // 只放行一次
  assert.notEqual(
    gateDeny({ id: 't2' }, 'danger-guard', '危险命令守卫', 'rm -rf build', '【面板】会递归删除整个项目'),
    '',
  )
})

test('用户拒绝、没被拦过、没写理由：都不放行', async () => {
  const ctx = ctxOf('t3')
  const none = await overrideRequest(ctx, { gate: 'push-guard', reason: '用户要推' })
  assert.equal(none.ok, false)
  assert.match(none.info, /没有拦过你/)
  gateDeny({ id: 't3' }, 'push-guard', '推送授权守卫', 'git push', '【面板】项目设置是「不推送」')
  assert.equal((await overrideRequest(ctx, { gate: 'push-guard', reason: ' ' })).ok, false)
  const p = overrideRequest(ctx, { gate: 'push-guard', reason: '用户要推' })
  replies.get(ctx.task.requests[0].id)!({ allow: false, message: '先别推' })
  const r = await p
  assert.equal(r.ok, false)
  assert.match(r.info, /先别推/)
  assert.notEqual(gateDeny({ id: 't3' }, 'push-guard', '推送授权守卫', 'git push', '【面板】项目设置是「不推送」'), '')
})

test('本对话不再询问：规则记进对话，同一个门禁之后都不拦，别的门禁照拦，新对话重新问', async () => {
  const ctx = ctxOf('t4')
  gateDeny(ctx.task, 'read-only-guard', '只读身份守卫', 'a.ts', '【面板】只读角色不能改文件')
  const p = overrideRequest(ctx, { gate: 'read-only-guard', reason: '用户说：直接改' })
  const req = ctx.task.requests[0]
  assert.equal(req.rule, 'gate:read-only-guard')
  assert.match(req.ruleLabel ?? '', /只读身份守卫/)
  replies.get(req.id)!({ allow: true, always: true })
  const r = await p
  assert.equal(r.ok, true)
  assert.match(r.info, /之后都不再拦/)
  assert.deepEqual(grantRules(ctx.task), ['gate:read-only-guard'])
  for (let i = 0; i < 3; i++)
    assert.equal(gateDeny(ctx.task, 'read-only-guard', '只读身份守卫', 'b.ts', '【面板】只读角色不能改文件'), '')
  assert.notEqual(gateDeny(ctx.task, 'danger-guard', '危险命令守卫', 'rm -rf x', '【面板】会删目录'), '')
  assert.notEqual(gateDeny({ id: 't5' }, 'read-only-guard', '只读身份守卫', 'b.ts', '【面板】只读角色不能改文件'), '')
})

test('卡上写的管多大范围跟着有没有勾选框走：没有勾选框的不提它，设置里打开了才提', async () => {
  const card = async (id: string, gate: string) => {
    const ctx = ctxOf(id)
    gateDeny(ctx.task, gate, '某个守卫', 'rm -rf build', '【面板】会删目录')
    const p = overrideRequest(ctx, { gate, reason: '用户说：删掉' })
    const req = ctx.task.requests[0]
    replies.get(req.id)!({ allow: false })
    await p
    return req.detail
  }
  // 危险命令、凭据、面板接口三个守卫默认不给「本对话不再询问」
  for (const gate of ['danger-guard', 'secret-guard', 'panel-port-guard']) {
    const d = await card(`t6-${gate}`, gate)
    assert.doesNotMatch(d, /不再询问/, gate)
    assert.match(d, /只放行这一次/, gate)
  }
  assert.match(await card('t6-ro', 'read-only-guard'), /不勾「本对话不再询问」只放行这一次/)
  await updateSettings((s) => ({
    ...s,
    language: 'zh' as const,
    grantRemember: { 'gate:danger-guard': true, 'gate:keep-going': false },
  }))
  assert.match(await card('t6-on', 'danger-guard'), /不勾「本对话不再询问」只放行这一次/)
  const stop = await card('t6-stop', 'keep-going')
  assert.doesNotMatch(stop, /不再询问/)
  assert.match(stop, /放行到你下一次发话/)
})

test('用户没放行时回给 Agent 的话：后面接的句号不重复，按之前的拒绝处理时也一样', async () => {
  const ctx = ctxOf('t7')
  ctx.task.messages = []
  const ask = async (gate: string, message?: string, always?: boolean) => {
    gateDeny(ctx.task, gate, '某个守卫', 'a.ts', '【面板】不能改文件')
    const p = overrideRequest(ctx, { gate, reason: '用户说：直接改' })
    const req = ctx.task.requests[0]
    if (req) {
      if (always) addGrant(ctx.task, req.ask!, { denied: true, label: req.title })
      replies.get(req.id)!({ allow: false, message })
    }
    return (await p).info
  }
  assert.equal(await ask('read-only-guard', '先别改。'), '用户没有放行，说：先别改。按门禁说的做，不要绕开。')
  assert.equal(await ask('read-only-guard', undefined, true), '用户没有放行。按门禁说的做，不要绕开。')
  const again = await ask('read-only-guard')
  assert.match(again, /没有再弹卡/)
  assert.doesNotMatch(again, /。）。|。。/)
})
