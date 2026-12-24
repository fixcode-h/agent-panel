/**
 * 额度用完、被限流后自动接上的判定（shared/quota-resume.ts）。
 * 运行：npx tsx --test shared/quota-resume.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  QUOTA_AUTO_MAX,
  QuotaResumeSettings,
  RATE_LIMIT_WAIT_MS,
  RESET_SLACK_MS,
  addSwap,
  planQuotaResume,
  resetFromLimits,
  resetFromText,
  swapHits,
  switchFailure,
} from './quota-resume.ts'
import type { AlertKind } from './schema.ts'
import { lifeNext } from './life-next.ts'

const NOW = Date.parse('2026-11-11T10:00:00Z')
const err = (kind: AlertKind, detail = '') => ({ id: 'e', role: 'system', alert: { kind, level: 'error', detail } })
const user = { id: 'u1', role: 'user' }

test('只认最后一条红色告警的分类，到用户最近一条消息为止', () => {
  assert.deepEqual(switchFailure([user, err('quota', 'insufficient_quota')]), {
    kind: 'quota',
    alert: 'quota',
    detail: 'insufficient_quota',
    step: '',
  })
  assert.equal(switchFailure([user, err('auth')]), undefined, '密钥无效要用户去改，不换')
  // 用户之后又发了消息：前面的额度失败不算这一轮的
  assert.equal(switchFailure([err('quota'), user]), undefined)
  // 黄色的重试提示不算失败
  const warn = { id: 'w', role: 'system', alert: { kind: 'rate_limit', level: 'warn' } } as never
  assert.equal(switchFailure([user, warn]), undefined)
})

test('从报错原文读恢复时间', () => {
  assert.equal(resetFromText('Claude AI usage limit reached|1762860000', NOW), 1762860000 * 1000)
  assert.equal(resetFromText('try again in 1 hour 37 minutes.', NOW), NOW + 97 * 60_000)
  assert.equal(resetFromText('resets in 2 days, upgrade to pro', NOW), NOW + 2 * 86400_000)
  const at = resetFromText("You've hit your limit · resets 3pm", NOW)!
  assert.ok(at > NOW && at - NOW <= 86400_000)
  assert.equal(new Date(at).getHours(), 15)
  // 网关的并发超限写 24 小时制（摸底报告第 10 条）
  const gw = resetFromText('membership concurrency limit exceeded: 11/10 resets 03:49', NOW)!
  assert.ok(gw > NOW && gw - NOW <= 86400_000)
  assert.deepEqual([new Date(gw).getHours(), new Date(gw).getMinutes()], [3, 49])
  assert.equal(resetFromText('quota exceeded', NOW), undefined)
})

test('额度窗口：用满的取最晚的，只标了限流取最早的', () => {
  const w = (usedPercent: number, h: number) => ({ id: String(h), usedPercent, resetsAt: NOW + h * 3600_000 })
  assert.equal(resetFromLimits({ windows: [w(100, 2), w(100, 50), w(40, 1)], at: '' }, NOW), NOW + 50 * 3600_000)
  assert.equal(resetFromLimits({ windows: [w(80, 3), w(60, 1)], limited: true, at: '' }, NOW), NOW + 3600_000)
  assert.equal(resetFromLimits({ windows: [w(80, 3)], at: '' }, NOW), undefined)
})

const base = {
  kind: 'quota' as const,
  detail: '',
  current: { cli: 'claude', model: 'opus' },
  input: 'u1',
  now: NOW,
  usable: () => true,
}

test('备用顺序：两个设置都关时不接；跳过正在用的和用过的，按顺序换', () => {
  assert.deepEqual(planQuotaResume({ ...base, settings: QuotaResumeSettings.parse({}) }), { type: 'none', why: 'off' })
  const settings = QuotaResumeSettings.parse({
    fallback: true,
    order: [
      { cli: 'claude', model: 'opus' },
      { cli: 'codex', model: 'gpt-5' },
      { cli: 'pi', model: '' },
    ],
  })
  const a = planQuotaResume({ ...base, settings })
  assert.equal(a.type, 'switch')
  assert.deepEqual(a.type === 'switch' && a.to, { cli: 'codex', model: 'gpt-5' })
  // 换过去之后又失败：不再换回 opus，也不再用 codex
  const b = planQuotaResume({ ...base, settings, current: { cli: 'codex', model: 'gpt-5' }, state: a.state })
  assert.deepEqual(b.type === 'switch' && b.to, { cli: 'pi', model: '' })
  // 都用过了、没开到点继续：不接
  const c = planQuotaResume({ ...base, settings, current: { cli: 'pi', model: '' }, state: b.state })
  assert.equal(c.type === 'none' && c.why, 'exhausted')
  // 不能用的（CLI 停用、角色固定了 CLI）跳过
  const d = planQuotaResume({ ...base, settings, usable: (f) => f.cli !== 'codex' })
  assert.deepEqual(d.type === 'switch' && d.to, { cli: 'pi', model: '' })
  // 用户发了新消息：从头算
  const e = planQuotaResume({ ...base, settings, input: 'u2', state: b.state })
  assert.deepEqual(e.type === 'switch' && e.to, { cli: 'codex', model: 'gpt-5' })
})

test('到点继续：知道时间就等到点，限流不知道时间等 5 分钟，额度不知道时间不等，次数有上限', () => {
  const settings = QuotaResumeSettings.parse({ waitReset: true })
  const known = planQuotaResume({ ...base, settings, detail: 'try again in 2 hours' })
  assert.equal(known.type, 'wait')
  assert.equal(known.type === 'wait' && known.until, NOW + 2 * 3600_000 + RESET_SLACK_MS)
  const rl = planQuotaResume({ ...base, settings, kind: 'rate_limit' })
  assert.equal(rl.type === 'wait' && rl.until, NOW + RATE_LIMIT_WAIT_MS)
  assert.equal(planQuotaResume({ ...base, settings }).type, 'none')
  const far = planQuotaResume({ ...base, settings, detail: 'try again in 30 days' })
  assert.equal(far.type === 'none' && far.why, 'far')
  // 同一条输入之后最多自动接几次
  const state = { input: 'u1', n: QUOTA_AUTO_MAX, tried: [] }
  const r = planQuotaResume({ ...base, settings, kind: 'rate_limit', state })
  assert.equal(r.type === 'none' && r.why, 'max')
})

test('供应商出故障：断网、网关断开、没响应、500 都算；登录失效、上下文超长不算', () => {
  const kindOf = (kind: AlertKind, detail = '') => switchFailure([user, err(kind, detail)])?.kind
  for (const k of ['network', 'gateway', 'no_response'] as const) assert.equal(kindOf(k), 'outage')
  assert.equal(kindOf('cli_exit', 'API Error: 500 {"type":"error","error":{"type":"api_error"}}'), 'outage')
  assert.equal(kindOf('cli_exit', 'unexpected status 520 <unknown>'), 'outage')
  assert.equal(kindOf('cli_exit', '第 500 行语法错误'), undefined)
  assert.equal(kindOf('auth', '401'), undefined)
  assert.equal(kindOf('context'), undefined)
  assert.equal(kindOf('quota'), 'quota')
})

test('供应商出故障只看备用顺序：跳过同一家的别的模型，备用用完就停，不等到点', () => {
  const order = [
    { cli: '', model: 'ds::flash' },
    { cli: '', model: 'glm::glm-5' },
  ]
  const keys = { current: 'ds::pro', of: (f: { model: string }) => f.model }
  const settings = QuotaResumeSettings.parse({ fallback: true, waitReset: true, order })
  const o = { ...base, settings, kind: 'outage' as const, keys }
  const a = planQuotaResume(o)
  assert.equal(a.type === 'switch' && a.to.model, 'glm::glm-5')
  assert.equal(a.state?.reason, undefined, '旧版本不认识的原因不写进对话')
  // 额度用完时同一家便宜的那个可以试
  const q = planQuotaResume({ ...o, kind: 'quota' })
  assert.equal(q.type === 'switch' && q.to.model, 'ds::flash')
  const b = planQuotaResume({ ...o, keys: { ...keys, current: 'glm::glm-5' }, state: a.state })
  assert.equal(b.type === 'switch' && b.to.model, 'ds::flash')
  const c = planQuotaResume({ ...o, keys: { ...keys, current: 'ds::flash' }, state: b.state })
  assert.equal(c.type === 'none' && c.why, 'exhausted')
  const only = QuotaResumeSettings.parse({ waitReset: true })
  assert.deepEqual(planQuotaResume({ ...o, settings: only }), { type: 'none', why: 'off' })
})

test('临时改道：故障换整家，额度只换这个模型；同一个来源只留最新的、排到最后', () => {
  const to = (model: string) => ({ cli: '', model })
  const hits = (key: string) => swaps.filter((s) => swapHits(s, key)).map((s) => s.to.model)
  let swaps = addSwap(undefined, { kind: 'quota', key: 'ds::pro', to: to('ds::flash'), at: '1' })
  assert.deepEqual([hits('ds::pro'), hits('ds::flash')], [['ds::flash'], []])
  swaps = addSwap(swaps, { kind: 'outage', key: 'ds::flash', to: to('glm::x'), at: '2' })
  assert.deepEqual([hits('ds::pro'), hits('ds::flash')], [['ds::flash', 'glm::x'], ['glm::x']])
  swaps = addSwap(swaps, { kind: 'quota', key: 'ds::pro', to: to('oa::y'), at: '3' })
  assert.deepEqual(
    swaps.map((s) => s.from),
    ['ds::*', 'ds::pro'],
  )
  // 用户发了新消息从头算次数，改道还在
  const settings = QuotaResumeSettings.parse({ fallback: true, order: [to('glm::x')] })
  const p = planQuotaResume({ ...base, settings, state: { input: 'old', n: 5, tried: ['glm::x'], swaps } })
  assert.equal(p.type, 'switch')
  assert.deepEqual(p.state?.swaps, swaps)
})

test('工作流运行按节点自己的报错判断；对话不看子任务的失败', () => {
  const at = (step: string, kind: AlertKind, detail = '') => ({ ...err(kind, detail), step })
  // 收尾时写在对话里的那一句（带 transient）没有原因，要往回找到节点里的
  const end = { ...err('cli_exit', '「实现」执行失败，原因见节点里的错误'), transient: true }
  const turn = [user, at('n1', 'gateway', '503'), end]
  const got = switchFailure(turn, new Set(['n1']))
  assert.deepEqual([got?.kind, got?.step, got?.alert], ['outage', 'n1', 'gateway'])
  assert.equal(switchFailure(turn, new Set(['n2'])), undefined, '那个节点后来过了，不是这次失败的原因')
  // 目录没了、面板自己抛错：换供应商没用，不翻前面节点的旧报错
  assert.equal(switchFailure([...turn, err('panel')], new Set(['n1'])), undefined)
  assert.equal(switchFailure([user, at('helper', 'network')]), undefined)
})

test('备用没失败过就能再用：工作流里另一个节点用的另一家也断了，还换到它', () => {
  const settings = QuotaResumeSettings.parse({ fallback: true, order: [{ cli: '', model: 'kimi::k3' }] })
  const of = (f: { model: string }) => f.model
  const o = { ...base, settings, kind: 'outage' as const }
  const a = planQuotaResume({ ...o, keys: { current: 'ds::pro', of } })
  const b = planQuotaResume({ ...o, keys: { current: 'glm::flash', of }, state: a.state })
  assert.equal(b.type === 'switch' && b.to.model, 'kimi::k3')
  const c = planQuotaResume({ ...o, keys: { current: 'kimi::k3', of }, state: b.state })
  assert.equal(c.type === 'none' && c.why, 'exhausted')
})

test('状态窗口：在等额度恢复时写出几点继续，按钮是现在继续', () => {
  const n = lifeNext({ kind: 'conversation', state: 'failed', mode: 'chat', quotaUntil: NOW + 3600_000 } as never, NOW)
  assert.match(n!.text, /自动继续/)
  assert.equal(n!.action?.kind, 'resume')
})
