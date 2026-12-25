/**
 * 一次性小活（起标题、提炼经验、进程建议、工作总结、AI 创建、优化说明文件）的唯一入口：给一段提示词，拿回一段文字。
 *
 * 走供应商的由面板直接调接口（./client.ts）：不用起一个 CLI，没装 Claude Code、Codex 也能用；
 * 用 CLI 账号登录、没有密钥可用的，和要在项目里读代码的（needsCli），照旧走本机 CLI（./cli.ts）。
 * 两条路都先看全局花费上限，跑完都记进账本。
 *
 * 直连失败不退回 CLI、不重试：错误原样交给调用方显示。悄悄换条路的话，用户看到的模型和实际用的不是一个，
 * 密钥不对、余额不够也永远发现不了
 */
import type { ApiConfig } from '../../shared/accounts.ts'
import { apiBaseUrl, missingKey } from '../../shared/cli/api-vendors.ts'
import { getCli } from '../../shared/clis.ts'
import { t } from '../../shared/i18n.ts'
import { apiModelInfo } from '../../shared/models/catalog.ts'
import { stripLongContext } from '../../shared/models/limits.ts'
import { ONESHOT_JOBS, type OneshotJob, type OneshotSpec } from '../../shared/oneshot/jobs.ts'
import { oneshotLangReminder, promptLangRules } from '../../shared/prompt-lang.ts'
import { cliMissingText, problemText } from '../../shared/providers/problem.ts'
import { modelRef } from '../../shared/providers/ref.ts'
import { refText } from '../../shared/providers/view.ts'
import type { Settings } from '../../shared/schema.ts'
import type { Money } from '../../shared/spend/money.ts'
import { runCliSettings, runModelName, type AgentRun } from '../../shared/settings.ts'
import { ApiSlot } from '../cli/api-slots.ts'
import { mergedModelCatalog } from '../cli/model-catalog-store.ts'
import { apiNotReady } from '../exec/api-ready.ts'
import type { invokeCli } from '../exec/invoke.ts'
import type { CliEvent } from '../exec/parsers.ts'
import { spendBlocked } from '../usage/cap.ts'
import { askCli } from './cli.ts'
import { askDirect } from './client.ts'
import { noteOneshot } from './spend.ts'

export { addText } from './cli.ts'

/** 只有走 CLI 时用得上的：在哪跑、什么权限、怎么提问和插话。直连接口时没有工具，也就没有这些 */
export interface OneshotCli extends Pick<
  Parameters<typeof invokeCli>[0],
  'askUser' | 'onAsk' | 'onControl' | 'readNotes'
> {
  /** 不写就在一个空的临时目录里跑，碰不到项目文件 */
  cwd?: string
  /** 不写用这个 CLI 的只读权限 */
  permission?: string
  /** 设置里的额外参数原样带上；默认去掉会放宽权限的 */
  ownArgs?: boolean
  /** 只要一行文字：CLI 能关工具、换极简系统提示的就这样跑（CLI 定义里的 textOnly 规则），不然每次都要上万 token */
  textOnly?: boolean
}

export interface OneshotInput {
  job: OneshotJob
  /** 调用方用 agentRun 算好的：哪个 CLI、哪家、哪个模型 */
  run: AgentRun
  settings: Settings
  prompt: string
  /** 记账算在哪个项目头上 */
  project?: string
  signal?: AbortSignal
  /** 要读项目里的文件：走供应商的也交给 CLI 跑 */
  needsCli?: boolean
  cli?: OneshotCli
  /** 执行中的事件；直连时只有 text_delta 和 thinking 两种 */
  onEvent?: (ev: CliEvent) => void
  /** 这家的并发名额占满了，在排队（true）、轮到了（false）；不用排的不调。界面据此说明为什么没动静 */
  onWait?: (waiting: boolean) => void
}

export interface OneshotResult {
  /** 正文；有 error 时是断开前收到的那部分 */
  text: string
  /** 没做成的原因，直接显示给用户 */
  error?: string
  /** 用户停的，不是出错 */
  stopped?: boolean
  /** 走的是直连接口 */
  direct: boolean
  /** 这次花了多少；没有单价算不出来、或者一个 token 都没用的没有 */
  cost?: Money
}

/**
 * 会不会直连：页面据此决定要不要显示插话、提问这些只有 CLI 才有的。
 * 算不出模型名的（CLI 绑的那家没拉过模型列表）也走 CLI：接口一定要模型名，CLI 不带也能用它自己的默认模型。
 * 地址、密钥只写在 CLI 环境变量里的老配置同理：面板手里没有，CLI 能跑
 */
export function goesDirect(o: Pick<OneshotInput, 'run' | 'settings' | 'needsCli'>): boolean {
  const { run, settings } = o
  if (!run.api || run.problem || !run.model || o.needsCli) return false
  const { api } = runCliSettings(settings, run)
  return !!api && !!apiBaseUrl(api) && !missingKey(api)
}

/** 是谁做的，写进报错和日志：直连的写「供应商 · 模型」，走 CLI 的写 CLI 的名字 */
export function oneshotBy(o: Pick<OneshotInput, 'run' | 'settings' | 'needsCli'>): string {
  const { run, settings } = o
  if (goesDirect(o)) return refText(modelRef(run.api, runModelName(run, settings)), settings)
  return getCli(run.cli)?.name ?? run.cli
}

/**
 * 开始之前就能知道做不了的原因（供应商删了、密钥解不开或没填、要用的 CLI 停用了），没有就是空串。
 * 后台跑的活先用它挡一下，点了按钮马上报出来，不用等任务建起来再看失败
 */
export function oneshotBlocked(o: Pick<OneshotInput, 'run' | 'settings' | 'needsCli'>): string {
  const { run, settings } = o
  const problem = run.problem ? problemText(run.problem, settings) : apiNotReady(run, settings)
  if (problem || goesDirect(o)) return problem
  if (!getCli(run.cli)) return t('未知的 Agent：{cli}', { cli: run.cli })
  return runCliSettings(settings, run).enabled ? '' : cliMissingText(run.route, settings, 'off')
}

export async function askOneshot(o: OneshotInput): Promise<OneshotResult> {
  const direct = goesDirect(o)
  const blocked = oneshotBlocked(o) || (await spendBlocked(o.run.api))
  if (blocked) return { text: '', error: blocked, direct }
  return direct ? askApi(o) : askCli(o)
}

async function askApi(o: OneshotInput): Promise<OneshotResult> {
  const { run, settings, job } = o
  const cs = runCliSettings(settings, run)
  const api = cs.api!
  const fail = (error: string, more = {}): OneshotResult => ({
    text: '',
    error: t('{provider}：{error}', { provider: api.name, error }),
    direct: true,
    ...more,
  })
  // 接口认的模型名：去掉配给那个 CLI 时加的 provider 前缀和长上下文后缀
  const model = stripLongContext(getCli(run.cli), runModelName(run, settings))
  const slot = new ApiSlot(api.id, api.name)
  // 和对话共用这家的并发名额，不然会撞限流；排队等的时间不算进超时
  let waited = false
  const got = await slot.take(o.signal ?? new AbortController().signal, () => {
    if (!waited) o.onWait?.(true)
    waited = true
  })
  if (waited) o.onWait?.(false)
  if (!got) return { text: '', error: t('已停止'), stopped: true, direct: true }
  try {
    const own = run.tier ? cs.tiers[run.tier.id].maxOutput : 0
    const spec: OneshotSpec = ONESHOT_JOBS[job]
    const r = await askDirect(api, {
      model,
      noThink: spec.noThink,
      maxOutput: await outputCap(job, model, api, own),
      timeoutMs: spec.timeoutMs,
      ...withLang(job, o.prompt),
      signal: o.signal,
      onEvent: (e) => o.onEvent?.(e.type === 'text' ? { ...e, type: 'text_delta' } : { ...e, delta: true }),
    })
    const cost = r.usage && (await noteOneshot({ job, project: o.project, api, model, tokens: r.usage }))
    const spent = cost && { cost }
    if (r.stopped) return { text: r.text, error: r.error, stopped: true, direct: true, ...spent }
    return r.error ? fail(r.error, { text: r.text, ...spent }) : { text: r.text, direct: true, ...spent }
  } finally {
    slot.drop()
  }
}

/** 最多输出多少：这种活自己的上限，再和模型的上限（那一档手动改过的、模型目录里的）取小，超了接口直接报 400 */
async function outputCap(job: OneshotJob, model: string, api: ApiConfig, own: number) {
  const known = apiModelInfo(model, api, await mergedModelCatalog().catch(() => []))
  return Math.min(ONESHOT_JOBS[job].maxOutput, own || (known.matched ? known.maxOutput : Infinity))
}

/**
 * 回复语言：走 CLI 的由 invokeCli 统一补（只要一段文字、换了极简系统提示的除外，见 ./cli.ts），
 * 直连不经过它，在这里补同样的两处（系统说明和末尾提醒）。标题不补：它要跟着用户消息的语言，不跟界面语言
 */
const withLang = (job: OneshotJob, prompt: string) =>
  job === 'title' ? { prompt } : { system: promptLangRules(), prompt: `${prompt}\n\n${oneshotLangReminder()}` }
