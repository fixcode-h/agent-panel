/**
 * 拒绝也认「本对话不再询问」：同一个询问之后直接按拒绝处理、不弹卡，别的照常问；撤销后又会问；
 * 用户后来又提起时，Agent 能经 request_override 请用户改主意。运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setLang } from '../../shared/i18n.ts'
import type { Task, ToolUse } from '../../shared/schema.ts'
import type { AskReply, CliEvent } from '../exec/parsers.ts'
import type { RpcContext } from '../exec/rpc/types.ts'

process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'agent-panel-denied-'))

const { addGrant, grantRules, removeGrant } = await import('../../shared/grants/store.ts')
const { autoAnswered, requestOf } = await import('../exec/ask-request.ts')
const { replies } = await import('../exec/panel-requests.ts')
const { codexAdapter } = await import('../exec/rpc/codex.ts')
const { answerRequest } = await import('../exec/requests.ts')
const { gateDeny, overrideRequest } = await import('../hooks/overrides.ts')
const { backgroundGrant } = await import('./background.ts')
const { grantGate } = await import('./gate.ts')
// 上面带起 server/lang.ts，界面语言跟着这台机器走；下面按中文核对
setLang('zh')

function setup(id: string) {
  const task = { id, mode: 'chat', workflows: [], steps: [], messages: [], requests: [], grants: { rules: [] } }
  let n = 0
  return {
    task: task as unknown as Task,
    signal: new AbortController().signal,
    newId: () => `${id}-${++n}`,
    changed: () => {},
  }
}
type Ctx = ReturnType<typeof setup>

/** CLI 发来一个运行命令的确认：不用人点的当场处理，否则弹卡、按 answer 回答。card 说明有没有弹卡 */
function cliAsk(ctx: Ctx, command: string, answer?: AskReply, extra: Record<string, unknown> = {}) {
  const got: AskReply[] = []
  const meta = { id: ctx.newId(), step: '', agentId: 'a' }
  const ev = {
    type: 'ask' as const,
    kind: 'command' as const,
    title: `运行命令：${command}`,
    detail: `第 ${meta.id} 次的理由`,
    rule: 'command:*',
    command,
    reply: (r: AskReply) => void got.push(r),
    ...extra,
  }
  const card = !autoAnswered(ctx.task, ev, meta)
  if (card) {
    const req = requestOf(ev, meta)
    ctx.task.requests.push(req)
    replies.set(req.id, ev.reply)
    if (answer) answerRequest(ctx.task, req.id, answer, ctx.newId)
  }
  return { card, got }
}
const NEVER = { allow: false, always: true }
const tick = () => new Promise((r) => setTimeout(r, 3))
/** 用户发一句话。前后各等一下：和记下拒绝的时间落在同一毫秒里分不出先后 */
async function says(ctx: Ctx, text: string) {
  await tick()
  const at = new Date().toISOString()
  ctx.task.messages.push({ role: 'user', text, tools: [], at } as unknown as Task['messages'][number])
  await tick()
}

test('勾着拒绝：同一条命令不再弹卡、直接回拒绝并说明，换一条照弹；没勾的只管那一次', () => {
  const ctx = setup('d1')
  assert.equal(cliAsk(ctx, 'npm publish', { allow: false }).card, true)
  const kept = cliAsk(ctx, 'npm publish', NEVER)
  assert.equal(kept.card, true, '上次没勾，这次照常问')
  assert.match(kept.got[0].advice!, /再请求同一个操作，面板会直接按拒绝处理/)
  assert.deepEqual(grantRules(ctx.task), [], '拒绝不能记成放行')

  const row = { kind: 'run', label: 'npm publish', detail: '' } as ToolUse
  ctx.task.messages.push({ role: 'agent', step: '', text: '', tools: [row] } as unknown as Task['messages'][number])
  const again = cliAsk(ctx, 'npm publish')
  assert.equal(again.card, false)
  assert.equal(again.got[0].allow, false)
  assert.match(again.got[0].advice!, /拒绝过这一个询问[\s\S]*不要重试，也不要换个写法[\s\S]*在回复里问用户/)
  assert.doesNotMatch(again.got[0].advice!, /request_override/, '用户没再提起，不给 Agent 弹卡的路')
  assert.deepEqual([row.grant?.via, row.grant?.denied], ['rule', true])
  assert.equal(cliAsk(ctx, 'npm publish --tag next').card, true)
  assert.equal(cliAsk(ctx, 'git push').card, true)
})

test('拒绝过的那一条比笼统的放行具体：后来允许了所有命令、交给后台跑，都还是拒绝；撤销后重新问', async () => {
  const ctx = setup('d2')
  cliAsk(ctx, 'npm publish', NEVER)
  cliAsk(ctx, 'git push', { allow: true, always: true })
  assert.equal(cliAsk(ctx, 'rm -rf dist').got[0].allow, true)
  assert.equal(cliAsk(ctx, 'npm publish').got[0].allow, false)
  assert.match(
    await backgroundGrant(ctx, { command: 'npm publish', step: '', agentId: '' }),
    /没有同意.*拒绝过这一个询问/,
  )

  const kept = ctx.task.grants.rules.find((g) => g.denied)!
  assert.equal(kept.label, '运行命令：npm publish')
  removeGrant(ctx.task, 'command:*')
  removeGrant(ctx.task, kept.rule)
  assert.equal(cliAsk(ctx, 'npm publish').card, true)
})

test('插件确认标题很泛：换了内容照常问；改文件换了改动也照常问', async () => {
  const ctx = setup('d3')
  const spec = { rule: 'plugin:x:delete', label: '删除资源', title: 'Agent 要删除资源', step: '', agentId: '' }
  const first = grantGate(ctx, { ...spec, detail: 'A' })
  answerRequest(ctx.task, ctx.task.requests[0].id, NEVER, ctx.newId)
  assert.deepEqual(await first, { allow: false, gone: false, message: '' })
  const again = await grantGate(ctx, { ...spec, detail: 'A' })
  assert.equal(!again.allow && again.before, true)
  void grantGate(ctx, { ...spec, detail: 'B' })
  assert.equal(ctx.task.requests.length, 1)

  const file = (diff: string) => ({ kind: 'file', title: '修改文件：src/a.ts', detail: '', command: undefined, diff })
  cliAsk(ctx, 'x', NEVER, file('-1\n+2'))
  assert.equal(cliAsk(ctx, 'x', undefined, file('-1\n+2')).card, false)
  assert.equal(cliAsk(ctx, 'x', undefined, file('-1\n+3')).card, true)
})

test('用户后来又提起：给 Agent request_override，用户同意就撤掉拒绝、重试不弹第二张卡；又拒绝就不再给', async () => {
  const ctx = setup('d4')
  cliAsk(ctx, 'npm publish', NEVER)
  assert.equal((await overrideRequest(ctx, { gate: 'denied-before', reason: '想发' })).ok, false, '用户没发过话')
  await says(ctx, '还是发一版吧')
  assert.match(cliAsk(ctx, 'npm publish').got[0].advice!, /request_override（gate 填 "denied-before"/)

  const no = overrideRequest(ctx, { gate: 'denied-before', reason: '用户说：还是发一版吧' })
  const card = ctx.task.requests[0]
  assert.equal(card.rule, undefined, '放行只有这一次，不给勾选框')
  assert.equal(card.title, 'Agent 请求放行你拒绝过的：npm publish', '标题写明是哪一个：点完后对话里只留标题')
  assert.match(card.detail, /npm publish[\s\S]*还是发一版吧/)
  answerRequest(ctx.task, card.id, { allow: false }, ctx.newId)
  assert.equal((await no).ok, false)
  assert.doesNotMatch(cliAsk(ctx, 'npm publish').got[0].advice!, /request_override/)

  await says(ctx, '发吧')
  cliAsk(ctx, 'npm publish')
  const yes = overrideRequest(ctx, { gate: 'denied-before', reason: '用户说：发吧' })
  answerRequest(ctx.task, ctx.task.requests[0].id, { allow: true }, ctx.newId)
  assert.equal((await yes).ok, true)
  assert.equal(cliAsk(ctx, 'npm publish').got[0].allow, true)
  assert.equal(cliAsk(ctx, 'npm publish').card, true, '放行只有一次，之后照常问')
})

test('Agent 用提问卡问了用户、用户答可以：和发消息一样算又提起；没回答的不算', async () => {
  const ctx = setup('d7')
  cliAsk(ctx, 'npm publish', NEVER)
  /** 弹一张提问卡，用户这样回答 */
  const asked = async (answer: AskReply) => {
    await tick()
    const meta = { id: ctx.newId(), step: '', agentId: 'a' }
    const ev = { type: 'ask' as const, kind: 'question' as const, title: '要发版吗', detail: '', reply: () => {} }
    ctx.task.requests.push(requestOf(ev, meta))
    replies.set(meta.id, ev.reply)
    answerRequest(ctx.task, meta.id, answer, ctx.newId)
    await tick()
  }
  await asked({ allow: false })
  assert.doesNotMatch(cliAsk(ctx, 'npm publish').got[0].advice!, /request_override/, '用户关掉了提问，没有新的话')
  await asked({ allow: true, answer: '可以，发吧' })
  assert.match(cliAsk(ctx, 'npm publish').got[0].advice!, /request_override（gate 填 "denied-before"/)
  const yes = overrideRequest(ctx, { gate: 'denied-before', reason: '用户答：可以，发吧' })
  answerRequest(ctx.task, ctx.task.requests[0].id, { allow: true }, ctx.newId)
  assert.equal((await yes).ok, true)
  assert.equal(cliAsk(ctx, 'npm publish').got[0].allow, true)
})

test('Codex 要写沙箱外的目录、要额外权限：理由每次换说法也算同一个询问，换了目录照常问', () => {
  const ctx = setup('d8')
  const events: CliEvent[] = []
  const io = { emit: (e: CliEvent) => events.push(e), send: () => {} } as unknown as RpcContext
  const codex = codexAdapter({ cwd: '/work', input: '', parse: () => [] } as unknown as Parameters<
    typeof codexAdapter
  >[0])
  const ask = (method: string, params: object, answer?: AskReply) => {
    codex.request!(io, { id: 9, method, params })
    return cliAsk(ctx, '', answer, { command: undefined, ...events.at(-1), reply: () => {} }).card
  }
  const dir = 'item/fileChange/requestApproval'
  assert.equal(ask(dir, { grantRoot: '/out', reason: '要写产物' }, NEVER), true)
  assert.equal(ask(dir, { grantRoot: '/out', reason: '构建结果放那边' }), false)
  assert.equal(ask(dir, { grantRoot: '/etc', reason: '要写产物' }), true)
  const more = 'item/permissions/requestApproval'
  assert.equal(ask(more, { permissions: { network: { enabled: true } }, reason: '装依赖' }, NEVER), true)
  assert.equal(ask(more, { permissions: { network: { enabled: true } }, reason: '下载包' }), false)
  assert.equal(ask(more, { permissions: { fileSystem: { write: ['/out'] } }, reason: '装依赖' }), true)
})

test('门禁放行卡勾着拒绝：理由换个说法也不再弹，用户再发话就重新问', async () => {
  const ctx = setup('d5')
  const block = () => gateDeny(ctx.task, 'read-only-guard', '只读守卫', 'src/a.ts', '【面板】只读')
  block()
  const first = overrideRequest(ctx, { gate: 'read-only-guard', reason: '用户说改' })
  answerRequest(ctx.task, ctx.task.requests[0].id, NEVER, ctx.newId)
  assert.equal((await first).ok, false)
  assert.match(ctx.task.messages.at(-1)!.text, /你下次发话之前/, '对话里写的范围和实际管到的一致')
  assert.match(ctx.task.grants.rules[0].label!, /src\/a\.ts$/, '同一个门禁拒绝过几个操作时，「放行规则」里分得清')
  block()
  const again = await overrideRequest(ctx, { gate: 'read-only-guard', reason: '用户确实要改' })
  assert.match(again.info, /没有再弹卡/)
  assert.equal(ctx.task.requests.length, 0)
  await says(ctx, '直接改')
  void overrideRequest(ctx, { gate: 'read-only-guard', reason: '用户说：直接改' })
  assert.equal(ctx.task.requests.length, 1)
})

test('旧数据没有询问键的请求：勾着拒绝只管这一次', () => {
  const ctx = setup('d6')
  const req = { id: 'old', kind: 'command', title: '运行命令：npm publish', detail: '', rule: 'command:*', options: [] }
  ctx.task.requests.push(req as unknown as Task['requests'][number])
  replies.set('old', () => {})
  answerRequest(ctx.task, 'old', NEVER, ctx.newId)
  assert.deepEqual(ctx.task.grants.rules, [])
  addGrant(ctx.task, 'command:*')
  assert.equal(cliAsk(ctx, 'npm publish').got[0].allow, true)
})
