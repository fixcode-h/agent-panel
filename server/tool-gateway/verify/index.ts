/**
 * 网关上的「改完自动校验」（ADR 0086）：gateway.ts 每次工具前（原来的守卫、钩子回答完之后）调 before，收尾前调 wrapEnd。
 *
 * Agent 改了对得上校验工具 role.paths 的文件先记下（shared/tool-gateway/verify/batch.ts）；它去做别的事
 * （下一个不是改文件的调用）或要收尾时，面板自己跑一次校验工具查这一批，只把报错随这次工具前回答的补充说明推回去，
 * 没报错什么都不说。超时、工具本身起不来照样写进说明和调用记录，不悄悄吞掉。只补说明，不改 Agent 的调用
 * （用户 2026-11-26 定：改完 Lua 由面板自己跑检查）。
 * Agent 自己跑 luac、自己拼编译命令时照常执行，由情境规则 custom-tool-instead 提醒它改用自建工具
 */
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type { BeforeEndDecision, BeforeEndInput, HookAnswer } from '../../../shared/hooks/index.ts'
import { hasPending, newBatch, noteEdits, takeBatch } from '../../../shared/tool-gateway/verify/batch.ts'
import { verifyRecord, type VerifyRecordBase } from '../../../shared/tool-gateway/verify/record.ts'
import { verifyNote, type VerifyOutput } from '../../../shared/tool-gateway/verify/text.ts'
import type { ToolCall } from '../../../shared/tool-gateway/types.ts'
import { addCall } from '../call-log.ts'
import { log } from '../../log.ts'
import { runVerify, type VerifyTool, type VerifyWhere } from './run.ts'

/** 由 for-call.ts 按项目接好 */
export interface VerifyDeps {
  where: VerifyWhere
  /** 这个项目能用的自建工具（读不进来、被盖住的已去掉）；一轮里只取一次 */
  tools: () => Promise<VerifyTool[]>
  /** 测试用：整次校验的限时（秒） */
  budgetSec?: number
}

export interface VerifyGateCtx {
  /** 记录里每行都一样的那几项（id、时间每行另给） */
  base: () => Omit<VerifyRecordBase, 'id' | 'at'>
  deps: VerifyDeps
}

export interface VerifyBeforeIn {
  call: ToolCall
  denied: boolean
  answer: HookAnswer
}

export interface VerifyStep {
  answer: HookAnswer
  pushes: { id: string; chars: number }[]
}

export interface VerifyGate {
  before: (x: VerifyBeforeIn) => Promise<VerifyStep>
  /** 套在收尾前判断外面：还有没校验的改动就先跑，有报错拦下收尾、把报错交回去 */
  wrapEnd: (
    inner: ((i: BeforeEndInput) => Promise<BeforeEndDecision>) | undefined,
    mark: (reason: string) => void,
  ) => (i: BeforeEndInput) => Promise<BeforeEndDecision>
}

const rel = (root: string, p: string) => {
  const r = path.relative(root, path.resolve(root, p))
  return r.startsWith('..') || path.isAbsolute(r) ? '' : r.replaceAll('\\', '/')
}

export function openVerify(c: VerifyGateCtx): VerifyGate {
  const batch = newBatch()
  let tools: Promise<VerifyTool[]> | undefined
  const verifiers = async () =>
    (await (tools ??= c.deps.tools().catch(() => []))).filter(
      (t) => t.tool.role?.kind === 'verify' && t.tool.effect === 'read',
    )

  /** 跑这一批，每个工具记一行调用记录 */
  const runBatch = async (): Promise<VerifyOutput[]> => {
    const list = await verifiers()
    const outs: VerifyOutput[] = []
    for (const b of takeBatch(batch)) {
      const t = list.find((x) => x.tool.id === b.tool)
      if (!t) continue
      const at = Date.now()
      const o = await runVerify(t, b.files, c.deps.where, c.deps.budgetSec)
      addCall(verifyRecord({ ...c.base(), id: randomUUID(), at }, o.run))
      log.info('gateway', '改完自动校验', { tool: t.tool.id, files: b.files.length, outcome: o.run.outcome })
      outs.push(o)
    }
    return outs
  }

  const pushOf = (outs: VerifyOutput[], text: string) =>
    outs.filter((o) => o.run.outcome !== 'ok').map((o) => ({ id: `verify:${o.run.tool}`, chars: text.length }))

  const before = async (x: VerifyBeforeIn): Promise<VerifyStep> => {
    const step: VerifyStep = { answer: x.answer, pushes: [] }
    if (x.denied) return step
    if (x.call.kind === 'edit') {
      const files = x.call.paths.map((p) => rel(c.deps.where.root, p)).filter(Boolean)
      if (files.length)
        noteEdits(
          batch,
          files,
          (await verifiers()).map((t) => ({ id: t.tool.id, paths: t.tool.role!.paths })),
        )
      return step
    }
    if (!hasPending(batch)) return step
    const outs = await runBatch()
    const note = verifyNote(outs)
    if (!note) return step
    return {
      answer: { ...x.answer, context: [x.answer.context, note].filter(Boolean).join('\n\n') },
      pushes: pushOf(outs, note),
    }
  }

  const wrapEnd: VerifyGate['wrapEnd'] = (inner, mark) => async (i) => {
    if (hasPending(batch)) {
      const note = verifyNote(await runBatch())
      if (note) {
        mark(note)
        return { block: true, reason: note, why: 'verify-auto' }
      }
    }
    return inner ? inner(i) : { block: false, why: 'verify-auto-ok' }
  }

  return { before, wrapEnd }
}
