/**
 * 一次用量记多少钱、记到哪：会话累计做差、按哪份单价、这一轮的明细和全局账本。运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { ApiConfig } from '../../shared/accounts.ts'
import { BUILTIN_MODEL_CATALOG, mergeCatalog, ModelCatalogEntry } from '../../shared/models/catalog.ts'
import type { Task } from '../../shared/schema.ts'

process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'agent-panel-cost-'))
const { createSpend } = await import('./run-cost.ts')
const { ledgerFor } = await import('../usage/ledger.ts')

const M = 1_000_000
const entries = BUILTIN_MODEL_CATALOG
const claude = { id: 'claude', cost: true }
const codex = { id: 'codex', cost: false }
const api = (id: string, models: string[] = [], more: object = {}) =>
  ApiConfig.parse({ id, name: id.toUpperCase(), models, ...more })
const by = (def: object, model: string, a?: ApiConfig, list = entries) => ({
  def: def as never,
  model,
  api: a,
  entries: list,
  usdCny: 7,
})
const task = (turn?: object) =>
  ({
    projectId: 'p1',
    usage: { agents: {}, inputTokens: 0, outputTokens: 0, costUsd: 0 },
    turns: turn && [turn],
  }) as unknown as Task
const total = (costTotal: number, more: object = {}) =>
  ({ type: 'usage', addCost: costTotal, costTotal, costSession: 's1', ...more }) as const
/** 北京时间周三 10:00（高峰）和 22:00（空闲） */
const PEAK = new Date('2026-12-23T02:00:00Z')
const OFF = new Date('2026-12-23T14:00:00Z')
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`)

test('续接会话：新进程第一次报的累计减去上次记下的，不重复记；同一进程里接着做差', () => {
  const tk = task()
  const spend = createSpend(tk, by(claude, 'claude-opus-5-6'))
  near(spend(total(1), ''), 1)
  near(spend({ ...total(1.5), addCost: 0.5 }, ''), 0.5)
  // 续接的新进程从 0 做差，addCost 是整个累计 1.8；只该记 0.3
  near(createSpend(tk, by(claude, 'claude-opus-5-6'))(total(1.8), ''), 0.3)
})

test('续接时 CLI 没带上次的累计、从 0 重新数：这一轮的钱照记，之后接着做差', () => {
  const tk = task()
  near(createSpend(tk, by(claude, 'claude-opus-5-6'))(total(10), ''), 10)
  const again = createSpend(tk, by(claude, 'claude-opus-5-6'))
  near(again({ ...total(0), addCost: 0 }, ''), 0)
  near(again(total(0.5), ''), 0.5)
  near(again({ ...total(0.8), addCost: 0.3 }, ''), 0.3)
  near(createSpend(tk, by(claude, 'claude-opus-5-6'))(total(1), ''), 0.2)
})

test('升级前的对话第一次续接：以前花的不在这个月里再算一遍；新开的会话照实记', () => {
  const old = () => {
    const tk = task()
    tk.sessions = { r: 's1' }
    tk.usage.costUsd = 10
    return tk
  }
  near(createSpend(old(), by(claude, 'claude-opus-5-6'))(total(10.4), ''), 0.4)
  near(createSpend(old(), by(claude, 'claude-opus-5-6'))({ ...total(10.4), costSession: 's2' }, ''), 10.4)
})

test('同一个会话里换供应商：换走时按那家的单价算，换回来时累计里别家虚报的部分不算进这一轮', () => {
  const tk = task()
  const ds = createSpend(tk, by(claude, 'deepseek-flash', api('ds')))
  // 这一轮按官方价算 2 元，不管 CLI 按 Claude 单价报的 9 美元
  near(ds(total(9, { addInput: M }), '', PEAK), 2 / 7)
  near(createSpend(tk, by(claude, 'claude-opus-5-6'))(total(9.5), ''), 0.5)
})

test('一轮里用了两家：明细各一行、分峰谷；没有单价的标出来，换成有单价的就去掉', () => {
  const turn = { status: 'running' } as { status: string; spend?: { api: string; model: string; cost: number }[] }
  const tk = task(turn)
  const ds = createSpend(tk, by(claude, 'deepseek-flash', api('ds')))
  ds({ type: 'usage', addInput: M }, '', PEAK)
  ds({ type: 'usage', addInput: M }, '', OFF)
  const other = createSpend(tk, by(codex, 'nobody-knows-this', api('x')))
  assert.equal(other({ type: 'usage', addInput: M }, '', PEAK), 0)
  assert.deepEqual(
    turn.spend?.map((l) => [l.api, l.model, l.cost]),
    [
      ['ds', 'deepseek-flash', 2 + 1],
      ['x', 'nobody-knows-this', 0],
    ],
  )
  assert.deepEqual(tk.usage.unpriced, ['nobody-knows-this'])
  const price = { input: 2, output: 1, cacheRead: 0, cacheWrite: 0 }
  const priced = mergeCatalog(entries, [
    ModelCatalogEntry.parse({ vendor: 'x', id: 'nobody-knows-this', context: 1000, maxOutput: 100, price }),
  ])
  assert.equal(createSpend(tk, by(codex, 'nobody-knows-this', api('x'), priced))({ type: 'usage', addInput: M }, ''), 2)
  assert.equal(tk.usage.unpriced, undefined)
})

test('CLI 报的名字对不上选的：是这家没列出来的内部名字就按选的记，是另一个列出来的模型照报的记', () => {
  const turn = { status: 'running' } as { status: string; spend?: { model: string; price: string }[] }
  const relay = api('relay', ['deepseek-flash', 'deepseek-pro'])
  const spend = createSpend(task(turn), by(claude, 'deepseek-flash', relay))
  spend({ type: 'usage', addInput: 10 }, 'relay-internal-7b', PEAK)
  spend({ type: 'usage', addInput: 10 }, 'DeepSeek-Flash', PEAK)
  spend({ type: 'usage', addInput: 10 }, 'deepseek-pro', PEAK)
  assert.deepEqual(
    turn.spend?.map((l) => [l.model, l.price]),
    [
      ['deepseek-flash', 'builtin'],
      ['deepseek-pro', 'builtin'],
    ],
  )
})

test('账本：轮次里的按轮算一次；轮次以外的（流程节点、预热、压缩）单独一行，一次调用算一次', async () => {
  const at = new Date(2025, 4, 6, 12)
  const ds = by(claude, 'deepseek-flash', api('ds'))
  const inTurn = createSpend(task({ status: 'running' }), ds)
  inTurn({ type: 'usage', addInput: 10 }, '', at)
  inTurn({ type: 'usage', addInput: 10 }, '', at)
  const node = createSpend(task({ status: 'done' }), ds)
  node({ type: 'usage', addInput: 5 }, '', at)
  node({ type: 'usage', addInput: 5 }, '', at)
  const days = await ledgerFor(at, at)
  assert.deepEqual(
    days['2025-05-06'].map((r) => [r.job, r.runs, r.inputTokens, r.project]),
    [
      ['', 1, 20, 'p1'],
      ['outside', 1, 10, 'p1'],
    ],
  )
})
