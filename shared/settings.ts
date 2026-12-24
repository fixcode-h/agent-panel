import { t } from './i18n.ts'
import { LINE_HEIGHT_DEFAULT } from './appearance-defaults.ts'
import { CLIS, getCli, MODEL_TIERS, type CliDefinition, type CliOption, type ModelTier } from './clis.ts'
import {
  AUTO_COMPACT_DEFAULT,
  CliSettings,
  LETTER_SPACING_DEFAULT,
  SETTINGS_DEFAULTS_VERSION,
  Settings,
  WORD_SPACING,
} from './schema.ts'
import {
  cliApi,
  apiInjection,
  apiModelIdFor,
  apiModelPrefix,
  modelForProtocol,
  modelsForProtocol,
  type ApiConfig,
} from './accounts.ts'
import { runKey } from './providers/ref.ts'
import { routeRun, turnSettings, type RunRoute, type RunSource } from './providers/route.ts'

export const defaultSettings = (): Settings => Settings.parse({})

/** 已经不再支持的 CLI：旧设置里还留着它们的配置 */
const REMOVED_CLI_IDS = new Set(['gemini']) // 模块状态：常量，加载后不改

/**
 * 读设置文件之前清掉已经移除的 Gemini 条目：协议枚举里没有 `gemini` 了，
 * 留着旧 API 会让 `Settings.safeParse` 整份失败，设置被当成损坏文件重置。
 * - apis 里 `protocol: 'gemini'` 的 API 配置整个去掉
 * - clis 里 Gemini CLI 的配置去掉；指向被去掉的 API 的「API 方式」回退到账号方式
 * 直接改传入的原始对象，返回是否有改动（调用方据此决定要不要写回）。幂等
 */
export function migrateRemovedClis(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false
  const s = raw as { apis?: unknown; clis?: Record<string, unknown> }
  let dirty = false
  const removedApis = new Set<string>()
  if (Array.isArray(s.apis)) {
    const kept = s.apis.filter((a) => {
      const protocol = a && typeof a === 'object' ? (a as { protocol?: unknown }).protocol : undefined
      if (protocol !== 'gemini') return true
      const id = (a as { id?: unknown }).id
      if (typeof id === 'string') removedApis.add(id)
      return false
    })
    if (kept.length !== s.apis.length) {
      s.apis = kept
      dirty = true
    }
  }
  if (s.clis && typeof s.clis === 'object') {
    for (const id of REMOVED_CLI_IDS) {
      if (id in s.clis) {
        delete s.clis[id]
        dirty = true
      }
    }
    // 被去掉的 API 不再存在，继续用 API 方式会没有可选的接口：回退到账号方式
    for (const cs of Object.values(s.clis)) {
      if (!cs || typeof cs !== 'object') continue
      const c = cs as { authMode?: unknown; apiId?: unknown }
      if (typeof c.apiId === 'string' && removedApis.has(c.apiId)) {
        c.apiId = ''
        c.authMode = 'account'
        dirty = true
      }
    }
  }
  return dirty
}

/**
 * 老设置里各项默认值的迁移：服务端（`server/settings.ts` 的 `getSettings`）
 * 共用这一份，返回是否有改动（调用方据此决定要不要写回）。只在读设置时做，幂等
 */
export function migrateSettingsDefaults(s: Settings): boolean {
  let dirty = false
  // 后台命令的并发默认值从 16 提到 64：存着的正好是旧默认值就升级，显式设过其他值的保持不动
  if (s.backgroundLimit === 16) {
    s.backgroundLimit = 64
    dirty = true
  }
  // 自动压缩的默认值从「按 Agent 自己的规则」（0）改成 70%：0 是界面上也有的选项，不能按值判断，
  // 只对没升过版本的设置迁一次；升过版本之后用户显式选回 0 不会被反复改掉
  if (s.defaultsVersion < 1) {
    for (const c of Object.values(s.clis)) if (c.autoCompact === 0) c.autoCompact = AUTO_COMPACT_DEFAULT
  }
  // 版本 2：默认配色从「Claude」换成「Claude Code」、界面英文字体从 Inter 换成系统字体（和 Claude Code 一样）。
  // 存着旧默认值的升级一次；之后用户再选回 Claude / Inter 不会被改掉
  if (s.defaultsVersion < 2) {
    if (s.appearance.palette === 'claude') s.appearance.palette = 'code'
    if (s.appearance.uiFont === 'inter') s.appearance.uiFont = 'system'
  }
  // 版本 3：默认字体换成英文 Maple Mono NL、中文思源黑体（代码字体本来就是 Maple Mono NL）。
  // 还是系统字体的升级一次，字间距、空格宽度还是系统字体的默认值（0）就跟着换成 Maple 的默认值
  if (s.defaultsVersion < 3) {
    const a = s.appearance
    if (a.uiFont === 'system') {
      a.uiFont = 'maple'
      if (a.letterSpacing === 0) a.letterSpacing = LETTER_SPACING_DEFAULT
      if (a.wordSpacing === WORD_SPACING.system) a.wordSpacing = WORD_SPACING.maple
    }
    if (a.cjkFont === 'system') a.cjkFont = 'noto'
  }
  // 版本 4：正文行高默认值 1.75 → 1.65。还是旧默认值的升级一次，之后再调回 1.75 不会被改掉
  if (s.defaultsVersion < 4 && s.appearance.lineHeight === 1.75) s.appearance.lineHeight = LINE_HEIGHT_DEFAULT
  // 版本 5：「显示额度」默认打开（用户 2026-12-11：账号登录时在 Token 用量里看 5 小时和每周额度）。
  // 以前默认关、存着 false 的打开一次；之后用户再关掉不会被改掉
  if (s.defaultsVersion < 5) for (const c of Object.values(s.clis)) c.showLimits = true
  if (s.defaultsVersion < SETTINGS_DEFAULTS_VERSION) {
    s.defaultsVersion = SETTINGS_DEFAULTS_VERSION
    dirty = true
  }
  return dirty
}

/**
 * 档位留空时用的模型：设置了具体的默认模型就跟随它（改了默认模型，空着的档位跟着变），
 * 否则用内置的建议值。默认模型本身是档位时不算，免得互相引用。
 */
export function tierFallback(def: CliDefinition | undefined, defaultModel: string, t: ModelTier) {
  return (defaultModel && !defaultModel.startsWith('@') ? defaultModel : '') || def?.tiers[t].model || ''
}

/**
 * 账号方式下实际用的模型：切回账号后，旧 API 方式留下的 provider 前缀和协议后缀不是账号模型 ID，
 * 执行时会被 CLI 判为 unknown model，去掉。设置页的下拉也按这个显示，和实际执行的一致。
 */
export function accountModelId(def: CliDefinition | undefined, api: ApiConfig | undefined, model: string) {
  if (!def?.auth || !api) return model
  const prefix = apiModelPrefix(def.auth, api)
  const native = prefix && model.startsWith(prefix) ? model.slice(prefix.length) : model
  const suffixes = {
    anthropic: ['-anthropic-messages', '-anthropic'],
    'openai-responses': ['-responses'],
    'openai-chat': ['-chat', '-completions'],
  }[api.protocol]
  const suffix = suffixes?.find((x) => native.endsWith(x))
  return suffix ? native.slice(0, -suffix.length) : native
}

/**
 * 设置里没填可执行文件时用哪个命令：服务端注册（server/cli/source.ts 的 nativeCommand），
 * 装了原生版的 CLI 返回原生版的完整路径，优先于 PATH 里的同名命令；网页没有注册，用定义里的命令
 */
// 模块状态：运行时，服务端启动时注册一次；没注册时按定义里的命令
let defaultCommand: ((cliId: string) => string | undefined) | undefined
export function registerDefaultCommand(fn: (cliId: string) => string | undefined) {
  defaultCommand = fn
}

/** 运行时要加的环境变量，排在最后、盖过用户填的：小工具「程序走代理」接管了某个 CLI 时去掉它自带的代理 */
// 模块状态：运行时，服务端启动时注册一次；网页没有注册
let runtimeEnv: ((cliId: string) => { key: string; value: string }[]) | undefined
export function registerCliEnv(fn: (cliId: string) => { key: string; value: string }[]) {
  runtimeEnv = fn
}

/** 某个 CLI 的有效设置：没配置过的项用默认值补齐 */
export function cliSettings(
  settings: Settings,
  cliId: string,
): CliSettings & { command: string; permission: string; api?: ApiConfig; apiArgs: string[] } {
  const def = getCli(cliId)
  const s = CliSettings.parse(settings.clis[cliId] ?? {})
  // 选的 API 换成这个 CLI 用的那种协议（地址也换成那种协议的）；协议对不上时为空
  const selectedApi = cliApi(
    def?.auth,
    settings.apis.find((a) => a.id === s.apiId),
    s.apiProtocol,
  )
  // API 模式：选的 API 协议对得上时，把接口地址、密钥按 CLI 定义里的规则加进环境变量和参数（所有调用 CLI 的地方都经过这里）
  const api = s.authMode === 'api' ? selectedApi : undefined
  const inject = def?.auth && api ? apiInjection(def.auth, api) : undefined
  const accountModel = (model: string) => (s.authMode === 'account' ? accountModelId(def, selectedApi, model) : model)
  const tier = (t: ModelTier) => ({
    model: accountModel(s.tiers[t].model || tierFallback(def, s.defaultModel, t)),
    effort: s.tiers[t].effort || def?.tiers[t].effort || '',
    // 0 是自动：不传给 CLI，面板估算时按模型的默认值
    context: s.tiers[t].context,
    maxOutput: s.tiers[t].maxOutput,
  })
  // 定义里的开关：没改过的用默认值；开着的把它的环境变量加上。下拉选项存的值不在可选项里（定义改过）时退回默认
  const options = Object.fromEntries((def?.options ?? []).map((o) => [o.id, optionValue(o, s.options[o.id])]))
  const optionEnv = (def?.options ?? []).filter((o) => options[o.id] === true).flatMap((o) => Object.entries(o.env))
  return {
    ...s,
    defaultModel: accountModel(s.defaultModel),
    options,
    api: inject ? api : undefined,
    // CLI 定义自带的环境变量在最前，开关的其次，用户和 API 的覆盖它们
    env: [
      ...[...Object.entries(def?.env ?? {}), ...optionEnv].map(([key, value]) => ({ key, value })),
      ...s.env,
      ...(inject?.env ?? []),
      ...(runtimeEnv?.(cliId) ?? []),
    ],
    extraArgs: inject ? [...s.extraArgs, ...inject.args] : s.extraArgs,
    // 只有 API 的参数（不含用户追加的）：不带用户参数调用 CLI 的地方也要带上，否则 Codex 找不到 provider
    apiArgs: inject?.args ?? [],
    command: s.command || defaultCommand?.(cliId) || def?.command || cliId,
    permission: s.permission || def?.defaultPermission || '',
    tiers: { high: tier('high'), medium: tier('medium'), low: tier('low') },
  }
}

/** 开关或下拉选项现在的值：没改过、或类型和定义对不上的（开关改成了下拉、选项删了）用定义里的默认值 */
export function optionValue(o: CliOption, saved: boolean | string | undefined): boolean | string {
  if (o.choices.length) return typeof saved === 'string' && o.choices.some((c) => c.id === saved) ? saved : o.default
  return typeof saved === 'boolean' ? saved : o.default
}

/** 一条环境变量；设置和 CLI 定义里的 env 都用这个形状 */
export type CliEnvEntry = CliSettings['env'][number]

/**
 * 把用户存的环境变量按 CLI 定义拆开：定义里自带的键算「覆盖」，其余是用户自己加的。
 * 实际启动 CLI 时后面的同名键覆盖前面的（`server/exec/process.ts` 的 childEnv 逐个赋值），
 * 所以先按 key 折叠成最后一个值再比较；值和定义里相同时不保留（等于没改），这样「恢复默认」就是删掉这一条覆盖。
 * 设置页的「默认环境变量」只列定义里的键，自由编辑区只列自己加的键，同一个键只有一个编辑入口。
 */
export function splitCliEnv(defEnv: Record<string, string> | undefined, env: CliEnvEntry[]) {
  const last = new Map<string, string>()
  for (const e of env) if (e.key) last.set(e.key, e.value)
  const overrides: Record<string, string> = {}
  const extra: CliEnvEntry[] = []
  for (const [key, value] of last) {
    // 用 hasOwn 而不是 key in：定义里的键可能是 constructor 这类原型上的名字
    if (defEnv && Object.hasOwn(defEnv, key)) {
      if (defEnv[key] !== value) overrides[key] = value
    } else extra.push({ key, value })
  }
  return { overrides, extra }
}

/**
 * 保存时把自由添加的变量和默认键的覆盖合成一份 env。
 * 同一个键只留最后一条，和实际启动时后写生效一致；覆盖排在后面、覆盖自由编辑区里的同名项。
 */
export function mergeCliEnv(extra: CliEnvEntry[], overrides: Record<string, string>) {
  const merged = new Map<string, string>()
  for (const e of extra) if (e.key) merged.set(e.key, e.value)
  for (const [key, value] of Object.entries(overrides)) merged.set(key, value)
  return [...merged].map(([key, value]) => ({ key, value }))
}

/**
 * 从设置页自由编辑的环境变量文本里取出 CLI 定义已有的键（最后一个同名键生效），其余行原样留下。
 * 逐字输入时调用方不能改文本（受控 textarea 的光标会跳到末尾），所以这里只解析、不重写；
 * 离开输入框时再用返回的 kept 把定义里已有的键移走。
 */
export function readCliEnvText(defEnv: Record<string, string> | undefined, text: string) {
  const values: Record<string, string> = {}
  const kept: string[] = []
  for (const line of text.split('\n')) {
    const row = line.trim()
    const at = row.indexOf('=')
    const key = at > 0 ? row.slice(0, at).trim() : ''
    if (key && !row.startsWith('#') && defEnv && Object.hasOwn(defEnv, key)) values[key] = row.slice(at + 1)
    else kept.push(line)
  }
  return { values, kept }
}

/**
 * 系统默认 CLI；设置里的值无效时用第一个。
 * 选的那个被停用了就换成按顺序第一个启用的，免得 Agent 一直落到停用的 CLI 上；一个都没启用时照旧返回设置里的值
 */
export function defaultCli(settings: Settings) {
  const set = getCli(settings.defaultCli) ? settings.defaultCli : CLIS[0].id
  if (cliSettings(settings, set).enabled) return set
  return (
    orderClis(CLIS, settings.cliOrder, (c) => cliSettings(settings, c.id).enabled).find(
      (c) => cliSettings(settings, c.id).enabled,
    )?.id ?? set
  )
}

/**
 * 按激活状态和拖动顺序排列 CLI：启用的排在停用的前面，拖动也不能跨过这条线；
 * 同一组里按拖动过的顺序，没拖过的按名字比较。
 */
export function orderClis<T extends { id: string; name?: string }>(
  list: T[],
  order: string[],
  isEnabled: (item: T) => boolean = () => true,
): T[] {
  const rank = (id: string) => {
    const i = order.indexOf(id)
    return i < 0 ? Number.POSITIVE_INFINITY : i
  }
  const name = (x: T) => x.name ?? getCli(x.id)?.name ?? x.id
  return [...list].sort((a, b) => {
    const group = Number(!isEnabled(a)) - Number(!isEnabled(b))
    if (group) return group
    const ra = rank(a.id)
    const rb = rank(b.id)
    if (ra !== rb) return ra < rb ? -1 : 1
    return name(a).localeCompare(name(b))
  })
}

/** 模型字段是档位时返回档位 */
export const tierOf = (model: string) => MODEL_TIERS.find((t) => model === `@${t.id}`)

/**
 * 模型不支持某个思考强度时换成最接近的那档：按 CLI 的档位顺序先往高找，再往低找（Pi 自己也是这样夹的）。
 * order 是 CLI 的全部档位，list 是这个模型支持的；want 为空或模型一档都不支持时返回空
 */
export function clampEffort(order: string[], list: string[], want?: string) {
  if (!want || !list.length) return ''
  if (list.includes(want)) return want
  const at = order.indexOf(want)
  if (at < 0) return ''
  for (let i = at + 1; i < order.length; i++) if (list.includes(order[i])) return order[i]
  for (let i = at - 1; i >= 0; i--) if (list.includes(order[i])) return order[i]
  return ''
}

/** CLI 支持这个思考强度吗；模型驱动的 CLI 交给执行前按模型判断，这里先放行 */
export const supportsEffort = (cli: string, effort: string) => {
  const def = getCli(cli)
  return !!def && (def.effortsFromModel || def.efforts.some((e) => e.id === effort))
}

const routeOf = (a: RunSource, settings: Settings) => routeRun(a, settings, () => defaultCli(settings))

/**
 * Agent 实际使用的 CLI：选了就是选的那个；没选时跟着模型所在的供应商配，都没有用系统默认。
 * 有 model 的一定要传进来：只传 cli 会算成默认档位用的那个 CLI
 */
export const agentCli = (a: RunSource, settings: Settings) => routeOf(a, settings).cli

/**
 * Agent 实际用哪个 CLI、哪家供应商、哪个模型、什么思考强度（只算选的，装没装、停没停用由执行前检查）：
 * - 模型写了供应商、或者没指定 CLI 而启用了全局三档的，按 shared/providers/route.ts 定；
 * - 其余照旧：模型为空时用 CLI 的默认模型（也可以是档位），档位换成这个 CLI 设置里对应的模型。
 * 思考强度依次取 Agent 自己的、档位的、CLI 默认的。
 *
 * 要这一轮的 CLI 设置（环境变量、接口、上下文）用 `runCliSettings(settings, run)`，
 * 不要再写 `cliSettings(settings, run.cli)`：那样取到的是这个 CLI 自己绑的那家，不是这一轮要用的那家
 */
export function agentRun(a: RunSource & { effort?: string }, settings: Settings) {
  const route = routeOf(a, settings)
  const { cli } = route
  const cs = runCliSettings(settings, { cli, route })
  const pick = route.model || cs.defaultModel
  const t = MODEL_TIERS.find((x) => x.id === route.tier) ?? tierOf(pick)
  let model = tierOf(pick) ? cs.tiers[tierOf(pick)!.id].model : pick
  // API 方式只认 API 里配的模型：别的协议后缀换成当前协议的，找不到就换成第一个可用模型。
  // 点名要某家某个模型的不走「换成第一个」：routeRun 已经查过它在不在列表里，不在就带着 problem 回来
  if (cs.api?.models.length && !route.problem) {
    const auth = getCli(cli)?.auth
    const prefix = apiModelPrefix(auth, cs.api)
    const native = prefix && model.startsWith(prefix) ? model.slice(prefix.length) : model
    const allowed = modelsForProtocol(cs.api.models, cs.api.protocol)
    // 没选模型时用 API 的第一个（模型列表里标「默认」的也是它）：空着不传 --model，
    // CLI 会退回它内置的默认模型（Claude Code 是 claude-opus-5-5），第三方网关不认就直接报错
    model = apiModelIdFor(modelForProtocol(native || allowed[0] || '', cs.api.protocol, allowed), auth, cs.api)
  }
  // Agent 自己选的思考强度换了 CLI 后可能不支持（例如跟随默认 CLI 换成了 Command Code），这时用档位的
  const own = a.effort && supportsEffort(cli, a.effort) ? a.effort : ''
  const effort = own || (t ? cs.tiers[t.id].effort : '') || cs.defaultEffort
  return { cli, model, effort, tier: t, api: cs.api?.id ?? '', route, problem: route.problem }
}
export type AgentRun = ReturnType<typeof agentRun>

/** 两次算出来的是不是换了：同名模型换了一家供应商也算（等下一句的进程、会话、预热都要重开） */
export const runChanged = (a: AgentRun, b: AgentRun) =>
  a.cli !== b.cli || a.api !== b.api || a.model !== b.model || a.effort !== b.effort

/** 这一轮的整份设置：clis[run.cli] 换成走这一轮的供应商；传给还在自己取 cliSettings 的旧代码用 */
export const runSettings = (settings: Settings, run: { route: RunRoute }) => turnSettings(settings, run.route)

/** 这一轮的 CLI 设置：接口、密钥、环境变量、上下文上限都是这一轮要用的那家的 */
export const runCliSettings = (settings: Settings, run: { cli: string; route: RunRoute }) =>
  cliSettings(turnSettings(settings, run.route), run.cli)

/**
 * 这一轮的模型在供应商那边叫什么：去掉 CLI 自己加的 provider 前缀（Pi、Command Code 的 `deepseek/`）。
 * 直连、记账、比「是不是同一个模型」都用它：`run.model` 是交给 CLI 的写法，直接发给接口会报模型不存在，
 * 记进账本会把同一个模型拆成两行。`bareModel` 去的是「供应商::」，不管这个前缀
 */
export function runModelName(run: Pick<AgentRun, 'cli' | 'model' | 'route'>, settings: Settings) {
  const api = runCliSettings(settings, run).api
  const prefix = api ? apiModelPrefix(getCli(run.cli)?.auth, api) : ''
  return prefix && run.model.startsWith(prefix) ? run.model.slice(prefix.length) : run.model
}

/** 一次运行的键：是谁家的哪个模型。备用顺序、临时改道按它比（shared/providers/ref.ts） */
export const runKeyOf = (run: Pick<AgentRun, 'cli' | 'api' | 'model' | 'route'>, settings: Settings) =>
  runKey({ cli: run.cli, api: run.api, model: runModelName(run, settings) })

/**
 * 角色自己写的额外参数这一轮带不带：参数是写给某个 CLI 的，角色自己会用哪个就是写给哪个的。
 * 对话里换了供应商、临时改道都可能换掉 CLI，别的 CLI 不认这些参数，一带上就启动失败
 */
export const roleArgs = (role: RunSource & { extraArgs: string[] }, cli: string, settings: Settings) =>
  role.extraArgs.length && agentCli(role, settings) === cli ? role.extraArgs : []

/**
 * Agent 实际用的权限：自己指定且这个 CLI 支持就用自己的，否则跟随 CLI 设置（换过 CLI 时旧值可能不认）。
 * 已经算出这一轮用哪个 CLI 的要传进来：临时改道换掉的 CLI 只看角色算不出来，会把原来那个 CLI 的权限档交给新的
 */
export function agentPermission(
  a: RunSource & { permission?: string },
  settings: Settings,
  cli = agentCli(a, settings),
) {
  const ok = a.permission && getCli(cli)?.permissions.some((p) => p.id === a.permission)
  return ok ? a.permission! : cliSettings(settings, cli).permission
}

/** 列表里显示的模型：「中档 · sonnet」「opus」「默认 · sonnet」 */
export function modelText(
  a: RunSource & { model: string; effort?: string },
  settings: Settings,
  /** 界面上显示的模型名（配了映射显示映射到的模型）；不给照原样。api 是这一轮的供应商 id，用账号时是空串 */
  name: (model: string, cli: string, api: string) => string = (m) => m,
) {
  const r = agentRun(a, settings)
  const tier = tierOf(a.model)
  const shown = r.model ? name(r.model, r.cli, r.api) : ''
  const m = shown || t('Agent 默认')
  return tier
    ? t('{tier}档 · {model}', { tier: tier.label, model: m })
    : a.model
      ? m
      : // 没选模型：直接写实际用的模型，CLI 名后面已经标了（默认），这里不再重复「默认」
        shown || t('默认模型')
}
