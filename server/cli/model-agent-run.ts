/**
 * 模型目录的两种联网查询（AI 补全单个模型、联网检查新模型）共用的一次 Agent 调用：
 * 按默认档位（或指定 CLI 的默认模型）跑，只给只读权限，不执行用户的额外参数；
 * 输出边跑边写进 job.text 给界面显示，失败时返回给用户看的原因。
 */
import { mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { getCli } from '../../shared/clis.ts'
import { LOOKUP_JOB } from '../../shared/spend/ledger.ts'
import { cliMissingText, problemText } from '../../shared/providers/problem.ts'
import { agentRun, runCliSettings, runSettings } from '../../shared/settings.ts'
import { apiNotReady } from '../exec/api-ready.ts'
import { childEnv } from '../exec/process.ts'
import { invokeCli } from '../exec/invoke.ts'
import { getSettings } from '../settings.ts'
import { AUTO_ANSWER } from '../asks.ts'
import { noteCliUse, usageMeter } from '../oneshot/cli.ts'
import { spendBlocked } from '../usage/cap.ts'
import { t } from '../../shared/i18n.ts'

export interface CatalogAgentJob {
  /** 指定用哪个 CLI；空的跟着默认档位走 */
  cli: string
  text: string
  abort: AbortController
}

/** 跑完返回 undefined（输出在 job.text 里），出错返回原因 */
export async function runCatalogAgent(job: CatalogAgentJob, prompt: string, minutes: number) {
  const settings = await getSettings()
  // 没指定 CLI 时跟着默认档位走（设置 → 模型）：只配了供应商的用户，默认 CLI 多半没登录
  const run = agentRun({ cli: getCli(job.cli) ? job.cli : '', model: '', effort: '' }, settings)
  const cli = run.cli
  const def = getCli(cli)
  if (!def) return t('没有可用的 Agent，请先在设置里安装并启用')
  if (run.problem) return problemText(run.problem, settings)
  const keyless = apiNotReady(run, settings)
  if (keyless) return keyless
  const cs = runCliSettings(settings, run)
  if (!cs.enabled) return cliMissingText(run.route, settings, 'off')
  const over = await spendBlocked(run.api)
  if (over) return over
  // 查询只需要读网页，用一个固定的临时工作目录，不留下每次查询的目录
  const cwd = path.join(tmpdir(), 'agent-panel-model-lookup')
  await mkdir(cwd, { recursive: true })
  let errors = ''
  let failed: string | undefined
  const meter = usageMeter(run.model)
  const r = await invokeCli({
    cliId: cli,
    settings: runSettings(settings, run),
    command: cs.command,
    build: {
      model: run.model,
      effort: run.effort,
      // 只读：AI 只需要联网查资料，不在用户目录里改东西
      permission: def.readOnly || cs.permission,
      // 不带用户追加的参数，但 API 的参数要带（Codex 的 provider 靠它）
      extraArgs: cs.apiArgs,
      maxTurns: cs.maxTurns || 60,
    },
    cwd,
    env: childEnv(cs.env),
    input: prompt,
    signal: job.abort.signal,
    timeoutMs: minutes * 60_000,
    askUser: () => false,
    // 查询只读资料：审批请求一律不批准，别让进程停在等用户确认上
    onAsk: (ev) => ev.reply(AUTO_ANSWER),
    onEvent: (ev) => {
      meter.see(ev)
      if (ev.type === 'text_delta') job.text = (job.text + ev.text).slice(-8000)
      else if (ev.type === 'text') job.text = (job.text ? `${job.text.trimEnd()}\n\n${ev.text}` : ev.text).slice(-8000)
      else if (ev.type === 'error') errors = ev.message
    },
  }).catch((e) => {
    failed = (e as Error).message
    return undefined
  })
  // 停掉的、出错的也花了钱
  await noteCliUse(def, cs.api, meter, { job: LOOKUP_JOB })
  if (!r) return failed ?? t('已停止')
  if (r.killed === 'stopped') return t('已停止')
  if (r.killed === 'timeout') return t('超过 {n} 分钟没有完成，已停止', { n: minutes })
  if (r.spawnError)
    return t('{error}。请确认已安装 {cli}（{hint}），或在设置里填写路径。', {
      error: r.spawnError,
      cli: def.name,
      hint: def.installHint,
    })
  if (r.code !== 0)
    return (
      [errors, r.stderr.trim().split('\n').slice(-4).join('\n')].filter(Boolean).join('\n') ||
      t('{cli} 退出码 {code}', { cli: def.name, code: String(r.code) })
    )
  return undefined
}
