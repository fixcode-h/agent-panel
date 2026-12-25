/** 一次性小活走本机 CLI 的那条路：用账号登录、没有密钥可直连的，以及要在项目里读代码的 */
import { mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { apiModelPrefix, nativeModelId, type ApiConfig } from '../../shared/accounts.ts'
import { getCli, type CliDefinition } from '../../shared/clis.ts'
import { t } from '../../shared/i18n.ts'
import { stripLongContext } from '../../shared/models/limits.ts'
import { ONESHOT_JOBS } from '../../shared/oneshot/jobs.ts'
import { oneshotLangReminder, promptLangRules } from '../../shared/prompt-lang.ts'
import { bareModel } from '../../shared/providers/ref.ts'
import { runCliSettings, runSettings } from '../../shared/settings.ts'
import type { TokenTotals } from '../../shared/usage.ts'
import { mergedModelCatalog } from '../cli/model-catalog-store.ts'
import { invokeCli } from '../exec/invoke.ts'
import type { CliEvent } from '../exec/parsers.ts'
import { childEnv, type ProcessResult } from '../exec/process.ts'
import { usedModel } from '../exec/run-cost.ts'
import type { OneshotInput, OneshotResult } from './index.ts'
import { noteOneshot, type OneshotSpend } from './spend.ts'

/** 设置里的额外参数可能放宽权限（跳过确认、换沙箱），这些活只要一段文字，去掉它们，保证只读 */
function safeArgs(args: string[]) {
  const out: string[] = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (/^--(dangerously-|yolo|full-auto|bypass)/.test(a) || a === '-y') continue
    if (/^(--permission-mode|--approval-mode|--sandbox|-s)$/.test(a)) {
      i++
      continue
    }
    if (/^--(permission-mode|approval-mode|sandbox)=/.test(a)) continue
    if (a === '-c' && /^sandbox_mode|^approval_policy/.test(args[i + 1] ?? '')) {
      i++
      continue
    }
    out.push(a)
  }
  return out
}

/** 把一个事件接到已有的正文后面：有的 CLI（和直连）一小段一小段给，有的整段给 */
export function addText(text: string, ev: CliEvent) {
  if (ev.type === 'text_delta') return text + ev.text
  if (ev.type === 'text') return text ? `${text.trimEnd()}\n\n${ev.text}` : ev.text
  return text
}

/** 把用量事件加起来，跑完记一笔。这些活每次都是新会话，CLI 报的会话累计费用就是这一次的 */
export function usageMeter(picked: string) {
  const tokens: TokenTotals = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
  let total = 0
  let added = 0
  let reported = ''
  return {
    tokens,
    picked,
    reported: () => reported,
    usd: () => total || added,
    see(ev: CliEvent) {
      if (ev.type !== 'usage') return
      if (ev.model) reported = ev.model
      tokens.inputTokens += ev.addInput ?? 0
      tokens.outputTokens += ev.addOutput ?? 0
      tokens.cacheReadTokens += ev.addCacheRead ?? 0
      tokens.cacheWriteTokens += ev.addCacheWrite ?? 0
      total = Math.max(total, ev.costTotal ?? 0)
      added += ev.addCost ?? 0
    },
  }
}

/** 起 CLI 跑完一次小活，把 meter 攒的记一笔 */
export async function noteCliUse(
  def: CliDefinition,
  api: ApiConfig | undefined,
  meter: ReturnType<typeof usageMeter>,
  o: Pick<OneshotSpend, 'job' | 'project'>,
) {
  // 中转报的常是内部名字，和对话里的一轮同一条规则认：不认的话这一笔没有单价，也就不算进全局上限
  const entries = await mergedModelCatalog().catch(() => [])
  const used = usedModel(meter.reported(), { def, api, model: meter.picked, entries })
  const model = bareModel(stripLongContext(def, used))
  return noteOneshot({
    ...o,
    api,
    def,
    model: api ? nativeModelId(model, apiModelPrefix(def.auth, api)) : model,
    tokens: meter.tokens,
    reportedUsd: meter.usd(),
  })
}

/** 只由 askOneshot 调：CLI 存不存在、停没停用、到没到花费上限都在那边查过了 */
export async function askCli(o: OneshotInput): Promise<OneshotResult> {
  const { run, settings, job } = o
  const via = o.cli ?? {}
  const def = getCli(run.cli)!
  const cs = runCliSettings(settings, run)
  const cwd = via.cwd ?? path.join(tmpdir(), 'agent-panel-assist')
  if (!via.cwd) await mkdir(cwd, { recursive: true })
  const { timeoutMs } = ONESHOT_JOBS[job]
  let text = ''
  let result: { ok: boolean; error?: string } | undefined
  const errors: string[] = []
  const meter = usageMeter(run.model)
  const r = await invokeCli({
    cliId: run.cli,
    settings: runSettings(settings, run),
    command: cs.command,
    build: {
      model: run.model,
      effort: run.effort,
      permission: via.permission ?? (def.readOnly || cs.permission),
      extraArgs: via.ownArgs ? cs.extraArgs : safeArgs(cs.extraArgs),
      ...(via.textOnly && { textOnly: true }),
    },
    cwd,
    env: childEnv(cs.env),
    input: textOnlyInput(o),
    signal: o.signal,
    timeoutMs,
    askUser: via.askUser,
    onAsk: via.onAsk,
    onControl: via.onControl,
    readNotes: via.readNotes,
    onEvent: (ev) => {
      // 只要一行的：CLI 先说一句再给结果时，留最后那段
      text = via.textOnly && ev.type === 'text' ? ev.text : addText(text, ev)
      if (ev.type === 'error') errors.push(ev.message)
      else if (ev.type === 'result') result = ev
      meter.see(ev)
      o.onEvent?.(ev)
    },
  })
  const cost = await noteCliUse(def, cs.api, meter, { job, project: o.project })
  const spent = cost && { cost }
  const fail = (error: string, more = {}): OneshotResult => ({ text, error, direct: false, ...spent, ...more })
  if (r.killed === 'stopped') return fail(t('已停止'), { stopped: true })
  if (r.killed === 'timeout') return fail(t('超过 {n} 分钟没有完成，已停止', { n: timeoutMs / 60_000 }))
  if (r.spawnError)
    return fail(
      t('{error}。请确认已安装 {cli}（{hint}），或在设置里填写路径。', {
        error: r.spawnError,
        cli: def.name,
        hint: def.installHint,
      }),
    )
  if (result ? !result.ok : r.code !== 0)
    return fail(t('{cli} 执行失败：{detail}', { cli: def.name, detail: failDetail(result?.error, errors, r) }))
  return { text, direct: false, ...spent }
}

/**
 * textOnly 跑的 CLI 换了极简系统提示，invokeCli 不再补回复语言，写在提示词最后。
 * 标题不补：它要跟着用户消息的语言
 */
const textOnlyInput = (o: OneshotInput) =>
  o.cli?.textOnly && o.job !== 'title' ? `${o.prompt}\n\n${promptLangRules()}\n\n${oneshotLangReminder()}` : o.prompt

/** 失败的细节：结果里的原因、中途报的错、stderr 的最后几行 */
const failDetail = (error: string | undefined, errors: string[], r: ProcessResult) =>
  [error, ...errors, r.stderr.trim().split('\n').slice(-6).join('\n')].filter(Boolean).join('\n') || t('没有更多信息')
