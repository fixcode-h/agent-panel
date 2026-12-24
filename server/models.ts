import { readFileSync, realpathSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { Hono } from 'hono'
import { CLIS, catalogEfforts, offEffort, type CliDefinition } from '../shared/clis.ts'
import { RpcSpec } from '../shared/cli-spec.ts'
import type { CliModel, CliModels, Settings } from '../shared/schema.ts'
import { clampEffort, cliSettings } from '../shared/settings.ts'
import { apiMappedModel, apiModelInfo, type ModelCatalogEntry } from '../shared/models/catalog.ts'
import { apiModelList, apiModelPrefix, apiProvider, modelsForProtocol, type ApiConfig } from '../shared/accounts.ts'
import { mergedModelCatalog } from './cli/model-catalog-store.ts'
import { claudeListModels } from './cli/claude-models.ts'
import { capture, childEnv } from './exec/process.ts'
import { rpcQuery } from './exec/rpc/query.ts'
import { getSettings } from './settings.ts'
import { resolveCommand } from './cli/source.ts'
import { detectClis } from './detect.ts'
import { expandHome } from './cli/extras.ts'
import { t } from '../shared/i18n.ts'

/**
 * 从本机 CLI 读取可用的模型：内置列表跟不上 CLI 的更新，也不知道用户账号能用哪些模型。
 * - Codex：通过 `codex app-server` 的 model/list 请求（和 Codex 自己的 /model 菜单同一个来源）
 * - Command Code：`cmdc --list-models`
 * - Pi：`pi --list-models`
 * - Claude Code：没有列出模型的命令，用内置的型号（opus / sonnet 这类别名不列，和具体型号重复），再加上用户在环境变量、settings.json 里配置的模型
 */

const TTL = 10 * 60_000
const cache = new Map<string, { at: number; data: CliModels }>() // 模块状态：缓存，丢了重算

const builtin = (def: CliDefinition): CliModel[] =>
  def.models.map((m) => ({ id: m.id, label: m.label, isDefault: m.isDefault }))

/** 按 id 去重，先出现的优先 */
function uniq(models: CliModel[]) {
  const seen = new Map<string, CliModel>()
  return models.filter((m) => {
    const first = seen.get(m.id)
    // 重复出现时保留默认标记（例如 settings.json 里把 opus 设成了默认）
    if (first) first.isDefault ||= m.isDefault
    else seen.set(m.id, m)
    return !first
  })
}

type Picked = { models: CliModel[]; auth?: 'account' | 'api'; from?: string }

/**
 * Codex：同一个 app-server 里读账号（account/read）、配置（config/read）和模型列表（model/list）。
 * ChatGPT 账号登录时用 model/list，就是账号能用的模型；API Key 或自定义 model_provider 时
 * model/list 只是内置预设，改用 config.toml 里配的模型（model、review_model、各 profile 的 model）。
 */
async function codexModels(command: string, env: NodeJS.ProcessEnv): Promise<Picked> {
  const got: { list?: CliModel[]; account?: any; config?: any } = {}
  // cli-id-ok: 这里就是 Codex 适配器内部，取它自己的定义
  const def = CLIS.find((c) => c.id === 'codex')
  const rpc = RpcSpec.parse(def?.rpc ?? {})
  // 和任务执行共用同一条 RPC 会话引擎：握手、请求配对、超时和收尾都一样
  const r = await rpcQuery({
    command,
    args: rpc.queryArgs,
    cwd: homedir(),
    env,
    handshake: rpc.handshake,
    jsonrpc: rpc.jsonrpc,
    requests: [
      // 旧版本的 Codex 不认识这两个请求，回错误或没有响应也继续读模型列表
      { method: 'account/read', params: {}, timeoutMs: 3000 },
      { method: 'config/read', params: {}, timeoutMs: 3000 },
      { method: 'model/list', params: { limit: 200 } },
    ],
  })
  const accountReply = r[0]
  const configReply = r[1]
  const listReply = r[2]
  got.account = accountReply?.error ? null : (accountReply?.result ?? null)
  got.config = configReply?.error ? null : (configReply?.result?.config ?? null)
  let rpcError = ''
  if (listReply?.error) rpcError = listReply.error.message ?? t('未知错误')
  else
    got.list = (listReply?.result?.data ?? [])
      .map((x: unknown) => x as Record<string, any>)
      .filter((m: Record<string, any>) => !m.hidden && typeof m.id === 'string')
      .map((m: Record<string, any>) => ({
        id: m.model || m.id,
        label: m.displayName || m.id,
        description: m.description || undefined,
        efforts: Array.isArray(m.supportedReasoningEfforts)
          ? m.supportedReasoningEfforts.map((e: any) => e.reasoningEffort).filter(Boolean)
          : undefined,
        isDefault: !!m.isDefault || undefined,
        defaultEffort: typeof m.defaultReasoningEffort === 'string' ? m.defaultReasoningEffort : undefined,
        fast: codexFast(m),
      }))
  const configured = codexConfigured(got.config).map((m) => ({ ...m, origin: 'config' as const }))
  const listed = (got.list ?? []).map((m) => ({ ...m, origin: 'cli' as const }))
  const account = got.account?.account
  const api =
    account?.type !== 'chatgpt' &&
    !!(account || got.account?.requiresOpenaiAuth === false || got.config?.model_provider)
  // config.toml 里写了 model 时它才是 Codex 实际用的默认模型
  if (configured.some((m) => m.isDefault)) listed.forEach((m) => delete m.isDefault)
  if (got.list?.length || configured.length)
    return {
      // 用 API / 自定义接口时 model/list 只是内置预设，配置文件里的排前面
      models: api ? [...configured, ...listed] : [...listed, ...configured],
      auth: account?.type === 'chatgpt' ? 'account' : api ? 'api' : undefined,
      from: account?.type === 'chatgpt' ? t('ChatGPT 账号') : configured.length ? 'config.toml' : undefined,
    }
  if (rpcError) throw new Error(t('Codex 返回错误：{error}', { error: rpcError }))
  // 回了但一个能选的模型都没有（回包格式变了、全被标成隐藏）：也要说出来，不能悄悄换成内置的建议
  if (got.list) throw new Error(t('Codex 返回的模型列表是空的'))
  throw new Error(t('Codex 没有返回模型列表'))
}

/** config.toml 里配的模型：顶层 model 是默认，其次 review_model 和各 profile 的 model */
export function codexConfigured(config: any): CliModel[] {
  if (!config || typeof config !== 'object') return []
  const out: CliModel[] = []
  const effort = typeof config.model_reasoning_effort === 'string' ? config.model_reasoning_effort : undefined
  if (typeof config.model === 'string' && config.model)
    out.push({
      id: config.model,
      label: config.model,
      description: t('默认模型（config.toml）'),
      isDefault: true,
      defaultEffort: effort,
    })
  if (typeof config.review_model === 'string' && config.review_model)
    out.push({ id: config.review_model, label: config.review_model, description: t('审查用的模型（review_model）') })
  for (const [name, p] of Object.entries((config.profiles ?? {}) as Record<string, any>))
    if (p && typeof p.model === 'string' && p.model)
      out.push({
        id: p.model,
        label: p.model,
        description: `profile「${name}」`,
        defaultEffort: typeof p.model_reasoning_effort === 'string' ? p.model_reasoning_effort : undefined,
      })
  return uniq(out)
}

/** 解析 `cmdc --list-models`：分组标题单独一行，模型行是「id  两个以上空格  说明」 */
export function parseCommandCodeModels(out: string): CliModel[] {
  const models: CliModel[] = []
  let group = ''
  for (const raw of out.split('\n')) {
    // oxlint-disable-next-line no-control-regex -- 故意匹配控制字符（ANSI 转义序列、不可见字符）
    const line = raw.replace(/\x1b\[[0-9;]*m/g, '').trimEnd()
    // 后面是用法说明和只能在无界面模式用的模型，不是可选的编码模型
    if (/^Pass the full id/i.test(line) || /^Decision models/i.test(line)) break
    if (!line.trim() || /^Available models/i.test(line) || /^Updated /.test(line)) continue
    const m = /^([A-Za-z0-9][\w.\-/:]*)\s{2,}(\S.*)$/.exec(line)
    if (m) {
      const isDefault = /\(default\)/i.test(m[2])
      models.push({
        id: m[1],
        label: m[1],
        description: m[2].replace(/\s*\(default\)\s*/i, ' ').trim(),
        group,
        ...(isDefault && { isDefault }),
      })
    } else if (!/\s{2,}/.test(line) && !line.startsWith(' ')) group = line.trim()
  }
  return models
}

/**
 * Command Code：`cmdc status` 判断有没有登录 Command Code 账号。登录了就列出全部模型（账号的加上自己接的 BYOK）；
 * 没登录只能用 ~/.commandcode/providers.json 里接的 BYOK 接口，只列这些。
 */
async function commandCodeModels(command: string, env: NodeJS.ProcessEnv): Promise<Picked> {
  const [r, st, catalog] = await Promise.all([
    capture(command, ['--list-models'], homedir(), env, 30_000),
    capture(command, ['status'], homedir(), env, 15_000).catch(() => null),
    commandCodeCatalog(command, env).catch(() => new Map<string, CatalogInfo>()),
  ])
  const models = parseCommandCodeModels(r.stdout).map((m) => {
    const info = catalog.get(m.id) ?? catalog.get(m.id.slice(m.id.lastIndexOf('/') + 1))
    if (!info) return m
    // 目录里写了窗口和思考强度就用它：模型不认的强度 CLI 会启动即报错退出，下拉里不能再给
    return {
      ...m,
      ...(info.window ? { contextWindow: info.window } : {}),
      ...(info.efforts ? { efforts: info.efforts } : {}),
    }
  })
  if (!models.length) {
    if (r.spawnError) throw new Error(r.spawnError)
    throw new Error((r.stderr || r.stdout).trim().split('\n').at(-1) || t('退出码 {code}', { code: String(r.code) }))
  }
  const status = (st?.stdout ?? '') + (st?.stderr ?? '')
  const loggedOut = /not authenticated|not logged in|未登录/i.test(status)
  // providers.json 里自己接的接口（BYOK）算配置文件里的模型，其余是 Command Code 账号的
  const tagged = models.map((m) => ({ ...m, origin: /\(byok\)/i.test(m.group ?? '') ? 'config' : 'cli' }) as CliModel)
  const byok = tagged.filter((m) => m.origin === 'config')
  if (!loggedOut)
    return {
      models: tagged,
      auth: st && !st.spawnError && st.code === 0 ? 'account' : undefined,
      from: t('Command Code 账号'),
    }
  // 没登录只能用 BYOK；没接 BYOK 时还是给出全部，否则下拉是空的，真正执行时 CLI 会提示登录
  return byok.length ? { models: byok, auth: 'api', from: 'providers.json' } : { models: tagged, auth: 'api' }
}

/**
 * Pi：`pi --list-models` 列出配好了凭据的提供方的模型（环境变量、auth.json、models.json 里自己接的都算），
 * 一行一个：provider、model、context、max-out、thinking、images。模型写成 provider/model，Pi 的 --model 认这种写法
 */
export function parsePiModels(
  out: string,
  efforts: string[],
  levels?: (id: string) => string[] | undefined,
): CliModel[] {
  const models: CliModel[] = []
  for (const raw of out.split('\n')) {
    const cells = raw
      // oxlint-disable-next-line no-control-regex -- 故意匹配控制字符（ANSI 转义序列、不可见字符）
      .replace(/\x1b\[[0-9;]*m/g, '')
      .trim()
      .split(/\s+/)
    if (cells.length < 5 || cells[0] === 'provider') continue
    const [provider, model, context, maxOut, thinking, images] = cells
    const w = parseContextSize(context)
    const out = parseContextSize(maxOut)
    // 只认表格里的行：上下文是「200K」这样的大小，thinking 列是 yes / no（提示文字不是模型）
    if (!w || !/^(yes|no)$/.test(thinking)) continue
    const id = `${provider}/${model}`
    // 能思考的模型按 Pi 自己的规则算档位（thinkingLevelMap）；不知道映射时也按 Pi 的默认：xhigh、max 不支持
    const own = levels?.(id) ?? piLevels({ reasoning: true })
    models.push({
      id,
      label: model,
      group: provider,
      contextWindow: w,
      ...(out ? { maxOutput: out } : {}),
      // 不支持思考的模型不给思考强度，选了 Pi 也会忽略
      efforts: thinking === 'yes' ? own.filter((e) => efforts.includes(e)) : [],
      // images 列：纯文本模型看不到附上的图片，选模型时要说明
      ...(/^(yes|no)$/.test(images ?? '') ? { images: images === 'yes' } : {}),
    })
  }
  return models
}

const PI_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

/**
 * Pi 判断一个模型支持哪些思考强度的规则（pi-ai 的 getSupportedThinkingLevels）：不能思考的只有 off；
 * thinkingLevelMap 里写成 null 的不支持；xhigh、max 要在映射里明确写出来才支持，其余没写的都支持
 */
export function piLevels(m: { reasoning?: boolean; thinkingLevelMap?: Record<string, unknown> }) {
  if (!m.reasoning) return ['off']
  return PI_LEVELS.filter((l) => {
    const v = m.thinkingLevelMap?.[l]
    return v !== null && (l === 'xhigh' || l === 'max' ? v !== undefined : true)
  })
}

/** Pi 安装包里 pi-ai 自带的一个模型：能不能思考、每档强度发给接口的值，以及走哪种接口 */
export interface PiBuiltinModel {
  provider: string
  id: string
  api: string
  reasoning: boolean
  thinkingLevelMap?: Record<string, unknown>
}

/**
 * Pi 依赖的 pi-ai 自带的模型目录（dist/providers/data/*.json），键是 provider/id。
 * 面板的模型目录不认识的模型（第三方接口上的 gpt-5.4-mini、qwen-max 这类）靠它知道能不能思考
 */
export async function piBuiltinModels(def: CliDefinition, command: string, env: NodeJS.ProcessEnv) {
  const known = new Map<string, PiBuiltinModel>()
  const pkg = [def.npmPackage, ...(def.npmRenameFrom ?? [])].map((name) => packageDir(command, env, name)).find(Boolean)
  if (!pkg) return known
  // pi-ai 是 Pi 的依赖：装在它自己的 node_modules 里，或者和它并列（同一个 scope 下）
  const scope = path.basename(path.dirname(pkg))
  const dirs = [path.join(pkg, 'node_modules', scope, 'pi-ai'), path.join(path.dirname(pkg), 'pi-ai')]
  for (const d of dirs) {
    const data = path.join(d, 'dist', 'providers', 'data')
    const files = await readdir(data).catch(() => [] as string[])
    for (const f of files.filter((x) => x.endsWith('.json'))) {
      try {
        const j = JSON.parse(await readFile(path.join(data, f), 'utf8'))
        // 按接口分组：{ "openai-completions": { "chat:deepseek-flash": { provider, id, reasoning, thinkingLevelMap } } }
        for (const group of Object.values(j ?? {}))
          for (const m of Object.values((group ?? {}) as Record<string, any>))
            if (m?.provider && m?.id && m.type !== 'image' && m.type !== 'classifier')
              known.set(`${m.provider}/${m.id}`, {
                provider: String(m.provider),
                id: String(m.id),
                api: String(m.api ?? ''),
                reasoning: !!m.reasoning,
                ...(m.thinkingLevelMap ? { thinkingLevelMap: m.thinkingLevelMap } : {}),
              })
      } catch {
        // 读不到或解析不了（文件不在、命令没装、不是合法 JSON）：按没有处理
      }
    }
    if (files.length) break
  }
  return known
}

/**
 * 按模型名在 pi-ai 自带的目录里找同一个模型：API 里的模型挂在面板自己的 provider 下，只能按名字对。
 * 同名的有好几家（官方、各种网关）时优先选接口和这个 API 一样的
 */
export function pickPiBuiltin(models: Iterable<PiBuiltinModel>, model: string, api: string) {
  const bare = model.slice(model.lastIndexOf('/') + 1).toLowerCase()
  const same = [...models].filter((m) => m.id.toLowerCase() === bare)
  return same.find((m) => m.api === api) ?? same[0]
}

/**
 * Pi 每个模型的思考强度：内置的模型从安装包里 pi-ai 的模型目录读（providers/data/*.json），
 * 自己接的模型和 modelOverrides 从 models.json 读（面板写 API 配置时也写在这里）。读不到的不放，按 Pi 的默认算
 */
async function piThinkingLevels(def: CliDefinition, command: string, env: NodeJS.ProcessEnv) {
  const known = new Map<string, { reasoning?: boolean; thinkingLevelMap?: Record<string, unknown> }>()
  for (const [k, m] of await piBuiltinModels(def, command, env))
    known.set(k, { reasoning: m.reasoning, thinkingLevelMap: m.thinkingLevelMap })
  // CLI 自己的模型表（用户自己配的提供方）和面板目录里的那份（面板里选的 API，由扩展登记）都要读
  const api = def.auth?.api
  for (const file of [api?.legacy?.file, api?.modelReasoning?.file]) {
    if (!file) continue
    try {
      const j = JSON.parse(await readFile(expandHome(file), 'utf8'))
      for (const [provider, p] of Object.entries<any>(j?.providers ?? {})) {
        for (const m of Array.isArray(p?.models) ? p.models : [])
          if (m?.id)
            known.set(`${provider}/${m.id}`, { reasoning: !!m.reasoning, thinkingLevelMap: m.thinkingLevelMap })
        // modelOverrides 只改内置模型的部分字段
        for (const [id, o] of Object.entries<any>(p?.modelOverrides ?? {})) {
          const base = known.get(`${provider}/${id}`)
          if (!base || !o || typeof o !== 'object') continue
          known.set(`${provider}/${id}`, {
            reasoning: o.reasoning ?? base.reasoning,
            thinkingLevelMap: o.thinkingLevelMap
              ? { ...base.thinkingLevelMap, ...o.thinkingLevelMap }
              : base.thinkingLevelMap,
          })
        }
      }
    } catch {
      // 读不到或解析不了（文件不在、命令没装、不是合法 JSON）：按没有处理
    }
  }
  return (id: string) => {
    const m = known.get(id)
    // 表格说能思考、目录里却写着不能：以表格为准，按默认档位算
    return m && piLevels({ ...m, reasoning: true })
  }
}

async function piModels(
  def: CliDefinition,
  command: string,
  env: NodeJS.ProcessEnv,
  apiArgs: string[],
): Promise<Picked> {
  // --offline：只读本机的模型表，不去联网检查更新
  const [r, levels] = await Promise.all([
    // API 的参数要带上（Pi 的 -e 扩展）：面板里选的 API 不在 Pi 自己的配置里，不带就列不出来
    capture(command, [...apiArgs, '--list-models', '--offline'], homedir(), env, 30_000),
    piThinkingLevels(def, command, env),
  ])
  // Pi 的模型表写在 stderr（stdout 是空的），错误信息和提示也在 stderr，合起来解析
  const text = [r.stdout, r.stderr].filter((s) => s.trim()).join('\n')
  const models = parsePiModels(
    text,
    def.efforts.map((e) => e.id),
    levels,
  )
  if (!models.length) {
    if (r.spawnError) throw new Error(r.spawnError)
    const msg = text.trim().split('\n').at(-1)
    // 一个提供方都没配时 Pi 只说没有模型，这时用内置的建议
    if (r.code === 0) return { models: [] }
    throw new Error(msg || t('退出码 {code}', { code: String(r.code) }))
  }
  return { models, from: t('Pi 已配置的提供方') }
}

/** 「1M」「256K」「1.05M」换成 token 数 */
export function parseContextSize(s: string) {
  const m = /^([\d.]+)\s*([KM])$/i.exec(s.trim())
  if (!m) return undefined
  return Math.round(Number(m[1]) * (m[2].toUpperCase() === 'M' ? 1_000_000 : 1_000))
}

/** 模型目录里的一条：上下文窗口和能用的思考强度（目录里没有的项不写） */
export type CatalogInfo = { window?: number; efforts?: string[] }

/**
 * Command Code 安装包里的模型目录（reference/models.md）：Context 列是上下文窗口，
 * Efforts 列是这个模型能用的思考强度（「—」表示不支持思考，列不认识时当不知道）。
 * 表格列：Id | Name | Context | Efforts | $/1M in/out | Min plan | Best for
 */
export function parseCommandCodeCatalog(md: string): Map<string, CatalogInfo> {
  const out = new Map<string, CatalogInfo>()
  for (const line of md.split('\n')) {
    const cells = line.split('|').map((c) => c.trim())
    const id = /^`([^`]+)`$/.exec(cells[1] ?? '')?.[1]
    if (!id) continue
    const info: CatalogInfo = {}
    const w = parseContextSize(cells[3] ?? '')
    if (w) info.window = w
    const cell = cells[4] ?? ''
    // 只认「off, low, high」和「—」这种写法；目录改版、这一列是别的内容时当不知道，不当成强度
    const efforts = /^[—–-]$/.test(cell)
      ? []
      : /^[a-z][a-z0-9]*(\s*,\s*[a-z][a-z0-9]*)*$/i.test(cell)
        ? cell.split(',').map((s) => s.trim())
        : undefined
    if (efforts) info.efforts = efforts
    if (info.window || efforts) out.set(id, info)
  }
  return out
}

/**
 * Command Code 每个模型的上下文窗口和思考强度。--list-models 不输出这些，从两处补：
 * 安装包里随版本更新的模型目录，以及 ~/.commandcode/providers.json 里自己接的模型写的 contextWindow / limit.context。
 */
async function commandCodeCatalog(command: string, env: NodeJS.ProcessEnv) {
  const out = new Map<string, CatalogInfo>()
  const pkg = packageDir(command, env, 'command-code')
  if (pkg) {
    const md = await readFile(path.join(pkg, 'dist/bundled/command-code-knowledge/reference/models.md'), 'utf8').catch(
      () => '',
    )
    for (const [k, v] of parseCommandCodeCatalog(md)) out.set(k, v)
  }
  try {
    const p = JSON.parse(await readFile(path.join(homedir(), '.commandcode', 'providers.json'), 'utf8'))
    // 结构因版本而异，按「带 contextWindow 的模型对象」找，键名或 id 都记上
    const walk = (v: any, key: string, prefix: string) => {
      if (!v || typeof v !== 'object') return
      const w = Number(v.contextWindow ?? v.limit?.context)
      const id = typeof v.id === 'string' ? v.id : key
      if (w > 0 && id) {
        out.set(id, { ...out.get(id), window: w })
        if (prefix) out.set(`${prefix}/${id}`, { ...out.get(`${prefix}/${id}`), window: w })
      }
      for (const [k, c] of Object.entries(v)) walk(c, Array.isArray(v) ? '' : k, key && !w ? key : prefix)
    }
    walk(p, '', '')
  } catch {
    // 读不到或解析不了（文件不在、命令没装、不是合法 JSON）：按没有处理
  }
  return out
}

/** 命令对应的 npm 包目录：顺着可执行文件（符号链接）往上找，Windows 的 .cmd 包装在 npm 前缀下的 node_modules 里 */
function packageDir(command: string, env: NodeJS.ProcessEnv, name: string) {
  const file = resolveCommand(command, env)
  if (!file) return undefined
  const has = (d: string) => {
    try {
      return JSON.parse(readFileSync(path.join(d, 'package.json'), 'utf8')).name === name
    } catch {
      return false
    }
  }
  let d = path.dirname(realpathSafe(file))
  for (let i = 0; i < 6; i++, d = path.dirname(d)) if (has(d)) return d
  const near = [
    path.join(path.dirname(file), 'node_modules', name),
    path.join(path.dirname(file), '..', 'lib', 'node_modules', name),
  ]
  return near.find(has)
}

const realpathSafe = (p: string) => {
  try {
    return realpathSync(p)
  } catch {
    return p
  }
}

/** Claude Code 用户自己配置的模型（第三方网关、固定版本等） */
async function claudeConfigured(env: NodeJS.ProcessEnv): Promise<CliModel[]> {
  const found: CliModel[] = []
  const keys: [string, string][] = [
    ['ANTHROPIC_MODEL', t('环境变量 ANTHROPIC_MODEL')],
    ['ANTHROPIC_DEFAULT_OPUS_MODEL', t('opus 对应的模型')],
    ['ANTHROPIC_DEFAULT_SONNET_MODEL', t('sonnet 对应的模型')],
    ['ANTHROPIC_DEFAULT_HAIKU_MODEL', t('haiku 对应的模型')],
  ]
  let settingsEnv: Record<string, string> = {}
  try {
    const dir = env.CLAUDE_CONFIG_DIR || path.join(homedir(), '.claude')
    const s = JSON.parse(await readFile(path.join(dir, 'settings.json'), 'utf8'))
    settingsEnv = s.env ?? {}
    if (typeof s.model === 'string' && s.model)
      found.push({ id: s.model, label: s.model, description: t('settings.json 里的默认模型'), isDefault: true })
  } catch {
    // 读不到或解析不了（文件不在、命令没装、不是合法 JSON）：按没有处理
  }
  for (const [k, desc] of keys) {
    const v = env[k] || settingsEnv[k]
    if (v) found.push({ id: v, label: v, description: desc })
  }
  return found
}

/**
 * Claude Code 的登录方式：`claude auth status` 输出 JSON。claude.ai 账号（订阅）登录时能用全部内置型号；
 * API Key、apiKeyHelper、Bedrock / Vertex 或自定义 ANTHROPIC_BASE_URL 时只列配置里写的模型。
 */
async function claudeAuth(command: string, env: NodeJS.ProcessEnv): Promise<'account' | 'api' | undefined> {
  if (env.ANTHROPIC_BASE_URL || env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN) return 'api'
  const r = await capture(command, ['auth', 'status'], homedir(), env, 15_000).catch(() => null)
  try {
    const s = JSON.parse(r?.stdout ?? '')
    if (s.apiProvider && s.apiProvider !== 'firstParty') return 'api'
    if (/api.?key/i.test(String(s.authMethod ?? ''))) return 'api'
    if (s.loggedIn) return 'account'
  } catch {
    // 读不到或解析不了（文件不在、命令没装、不是合法 JSON）：按没有处理
  }
  return undefined
}

/**
 * 用模型目录补齐 CLI 没有报告的项：上下文窗口、最大输出、可选思考强度和默认强度。
 * 目录里没有的模型保持原样，执行时按 1M / 128K 估算，思考强度交给 CLI 自己判断。
 */
function withCatalog(
  models: CliModel[],
  entries: ModelCatalogEntry[],
  def: CliDefinition,
  api?: ApiConfig,
): CliModel[] {
  const off = offEffort(def)
  return models.map((m) => {
    // 配了映射的模型：思考强度只按映射到的模型给（不用 CLI 自己报的），和界面上显示的映射模型名对得上
    if (apiMappedModel(m.id, api)) m = { ...m, efforts: undefined, defaultEffort: undefined }
    const info = apiModelInfo(m.id, api, entries)
    if (!info.matched || !info.entry) return m
    const entry = info.entry
    // 只保留这个 CLI 认识的强度 id；目录里有、CLI 没有的不往下拉里放；CLI 能关思考时补上「关」
    const efforts = catalogEfforts(def, entry.efforts)
    // 目录的默认档不在列表里时退到最低的思考档，不默认关掉思考
    const defaultEffort = efforts.includes(entry.defaultEffort)
      ? entry.defaultEffort
      : (efforts.find((e) => e !== off) ?? '')
    return {
      ...m,
      contextWindow: m.contextWindow ?? entry.context,
      maxOutput: m.maxOutput ?? entry.maxOutput,
      ...(m.efforts ? {} : { efforts }),
      ...(m.defaultEffort ? {} : { defaultEffort: defaultEffort || undefined }),
    }
  })
}

/** API 模式：用全局 API 里配的模型，并按 CLI 的要求补 provider 前缀 */
function apiModelsFor(def: CliDefinition, api: ApiConfig): CliModels {
  const prefix = apiModelPrefix(def.auth, api)
  // 按协议只列匹配后缀的模型；不带后缀的通用模型都列
  const list = modelsForProtocol(apiModelList(api, prefix), api.protocol)
  return {
    source: 'builtin',
    models: list.map((m, i) => ({
      id: m,
      label: m,
      isDefault: i === 0 || undefined,
      origin: 'config' as const,
    })),
    efforts: [],
    auth: 'api',
    from: api.name,
  }
}

/** 从 CLI 自己的配置/列表读模型 */
async function modelsFromCli(
  def: CliDefinition,
  command: string,
  env: NodeJS.ProcessEnv,
  apiArgs: string[] = [],
): Promise<CliModels | undefined> {
  if (def.modelsFrom === 'codex' || def.modelsFrom === 'commandcode') {
    const p = def.modelsFrom === 'codex' ? await codexModels(command, env) : await commandCodeModels(command, env)
    return { source: 'cli', models: p.models, efforts: [], auth: p.auth, from: p.from }
  }
  if (def.modelsFrom === 'pi') {
    const p = await piModels(def, command, env, apiArgs)
    return { source: 'cli', models: p.models, efforts: [], from: p.from }
  }
  if (def.modelsFrom === 'claude') {
    const [auth, found, listed] = await Promise.all([
      claudeAuth(command, env),
      claudeConfigured(env),
      // 读不到（版本太老不认 initialize、启动失败）时退回内置的型号，并把原因显示出来
      claudeListModels(
        command,
        env,
        def.efforts.map((e) => e.id),
      ).then(
        (models) => ({ models, error: '' }),
        (e: Error) => ({ models: [] as CliModel[], error: e.message }),
      ),
    ])
    const configured = found.map((m) => ({ ...m, origin: 'config' as const }))
    const read = listed.models.length > 0
    const base = (read ? listed.models : builtin(def)).map((m) => ({ ...m, origin: 'cli' as const }))
    // settings.json 里写了 model 时它才是默认
    if (configured.some((m) => m.isDefault)) base.forEach((m) => delete m.isDefault)
    if (auth === 'api' && configured.length)
      return { source: 'cli', models: [...configured, ...base], efforts: [], auth, from: t('settings.json / 环境变量') }
    return read
      ? {
          source: 'cli',
          models: [...base, ...configured],
          efforts: [],
          auth,
          from: auth === 'account' ? t('Claude 账号') : undefined,
        }
      : { source: 'builtin', models: [...base, ...configured], efforts: [], auth, error: listed.error || undefined }
  }
  return undefined
}

/** 按登录方式查模型时指定的方式：设置页切换后还没保存时也能先读到对应的列表 */
export type ModelsMode = { authMode: 'account' | 'api'; apiId?: string; apiProtocol?: string }

/**
 * 缓存按「CLI + 登录方式 + 选的 API」分开存：账号和 API 来回切换时直接用已经读过的，不用每次都重跑 CLI。
 * provider 取写进 CLI 配置的那个名字：这一轮的设置里已经把它填上了（shared/providers/route.ts 的 turnSettings），
 * 存着的设置里多半是空的，按原字段比会当成两家
 */
function cacheKey(id: string, api: ApiConfig | undefined) {
  if (!api) return `${id}|account`
  const provider = apiProvider(api, CLIS.find((c) => c.id === id)?.auth?.api?.defaultProvider)
  return `${id}|api|${JSON.stringify([api.id, api.name, provider, api.protocol, api.baseUrl, api.models, api.modelMap])}`
}

/** 用已保存的设置算出来的缓存项：执行任务时查上下文窗口用 */
const live = new Map<string, string>() // 模块状态：缓存，丢了重算

export async function cliModels(id: string, refresh = false, mode?: ModelsMode): Promise<CliModels> {
  const def = CLIS.find((c) => c.id === id)
  if (!def) throw new Error(t('未知的 Agent：{cli}', { cli: id }))
  const settings = await getSettings()
  const effective = mode
    ? {
        ...settings,
        clis: {
          ...settings.clis,
          [id]: {
            ...(settings.clis[id] ?? {}),
            authMode: mode.authMode,
            apiId: mode.apiId ?? '',
            apiProtocol: mode.apiProtocol ?? '',
          },
        } as typeof settings.clis,
      }
    : settings
  const cs = cliSettings(effective, id)
  const saved = cliSettings(settings, id)
  // 不缓存的两种情况：要的是 API 方式但这个 API 还没保存（或协议对不上），读出来的其实是账号的列表；
  // 列表要看 CLI 配置文件的（Claude Code、Codex），还没保存切换时配置文件还是另一种方式的样子
  const unresolved =
    (mode?.authMode === 'api' && !cs.api) ||
    (!!mode && saved.api?.id !== cs.api?.id && def.auth?.api?.modelSource !== 'cli')
  const key = cacheKey(id, cs.api)
  if (!mode) live.set(id, key)
  const hit = cache.get(key)
  if (!refresh && !unresolved && hit && Date.now() - hit.at < TTL) return hit.data
  const entries = await mergedModelCatalog().catch(() => [])
  const applyCatalog = (data: CliModels) => {
    data.models = withCatalog(uniq(data.models), entries, def, cs.api)
    data.efforts = [...new Set(data.models.flatMap((m) => m.efforts ?? []))]
    return data
  }
  const remember = (data: CliModels) => {
    // 读失败的不缓存：启动慢、网络抖一下就要等十分钟才会重读
    if (!unresolved && !data.error) cache.set(key, { at: Date.now(), data })
    return data
  }

  if (cs.api) {
    const fallback = apiModelsFor(def, cs.api)
    const spec = def.auth?.api
    // 能写进 CLI 配置、CLI 也能列模型的（Command Code、Pi），只取 API 里配的那几个模型；
    // 配置文件里以前留下的其他模型不再显示。
    if (spec?.modelSource !== 'cli' || !def.modelsFrom) return remember(applyCatalog(fallback))
    const st = (await detectClis()).find((c) => c.id === id)
    if (!st?.installed || !cs.enabled) return remember(applyCatalog(fallback))
    try {
      const listed = await modelsFromCli(def, cs.command, childEnv(cs.env), cs.apiArgs)
      if (!listed) return remember(applyCatalog(fallback))
      const byId = new Map(listed.models.map((m) => [m.id, m]))
      const models = fallback.models.map((m) => {
        const hit = byId.get(m.id)
        return hit ? { ...hit, id: m.id, isDefault: m.isDefault } : m
      })
      return remember(applyCatalog({ ...fallback, source: listed.source, models, from: cs.api.name }))
    } catch {
      // 读失败不缓存：下次再试
      return applyCatalog(fallback)
    }
  }

  const env = childEnv(cs.env)
  // 没安装的 CLI 没法读，用内置列表并说明原因。停用的照样读：读模型只问一句就停，不跑任务；
  // 设置页里停用着的 CLI 也要能看到账号真正能用的模型（以前停用时悄悄给内置建议，看起来像账号拿不到新模型）
  const st = (await detectClis()).find((c) => c.id === id)
  if (!st?.installed)
    return {
      source: 'builtin',
      models: builtin(def),
      efforts: [],
      error: t('没找到本机安装的 {cli}', { cli: def.name }),
    }
  let data: CliModels
  try {
    data = (await modelsFromCli(def, cs.command, env)) ?? { source: 'builtin', models: builtin(def), efforts: [] }
  } catch (e) {
    data = { source: 'builtin', models: builtin(def), efforts: [], error: (e as Error).message }
  }
  if (data.source === 'cli' && !data.models.length) data = { source: 'builtin', models: builtin(def), efforts: [] }
  // 账号方式只列账号能用的模型：CLI 配置里自己接的接口（以前 API 方式写进去的、或用户自己接的）
  // 也会出现在 CLI 的列表里，这些不是账号的模型。只有这些可用时（没登录）才照旧列出来
  if (data.source === 'cli' && def.auth?.api?.modelSource === 'cli') {
    const selected = settings.apis.find((a) => a.id === cs.apiId)
    const prefix = selected ? apiModelPrefix(def.auth, selected) : ''
    const own = data.models.filter((m) => m.origin !== 'config' && !(prefix && m.id.startsWith(prefix)))
    if (own.length && own.length < data.models.length) data = { ...data, models: own }
  }
  return remember(applyCatalog(data))
}

/** Command Code 的上下文窗口只要读文件，不用跑 CLI，执行任务时模型列表还没读过也能查到 */
export async function knownWindows(id: string, settings?: Settings): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  for (const [k, v] of await knownCatalog(id, settings)) if (v.window) out.set(k, v.window)
  return out
}

/** 这个 CLI 的模型目录（目前只有 Command Code 有）；读不到时是空的 */
async function knownCatalog(id: string, settings?: Settings): Promise<Map<string, CatalogInfo>> {
  if (CLIS.find((c) => c.id === id)?.modelsFrom !== 'commandcode') return new Map()
  const cs = cliSettings(settings ?? (await getSettings()), id)
  return commandCodeCatalog(cs.command, childEnv(cs.env)).catch(() => new Map<string, CatalogInfo>())
}

/** CLI 明确说过不能调整思考强度的模型：进程内记住，之后不再传 */
const noEffort = new Set<string>() // 模块状态：缓存，丢了重算
const noEffortKey = (cli: string, model: string) => `${cli}\n${model}`
export const markNoEffort = (cli: string, model: string) => noEffort.add(noEffortKey(cli, model))
/** 这个模型是不是被 markNoEffort 记过：执行时据此在对话里说明「选的思考强度这次没传」，不让它悄悄失效 */
export const effortRejected = (cli: string, model: string) => noEffort.has(noEffortKey(cli, model))

/**
 * 执行前挡一下模型不认的思考强度：CLI 会启动即报错退出（退出码 1），整个任务就白跑了。
 * 依据是 CLI 报的模型列表（Codex、Pi、Command Code）和 Command Code 安装包里的模型目录；
 * 这个模型不知道该怎么判时照原样传，交给 CLI 自己决定。
 * settings 传这一轮的（runSettings）：模型映射按这一轮那家的查，不是 CLI 自己绑的那家
 */
export async function supportedEffort(
  id: string,
  model: string,
  effort?: string,
  settings?: Settings,
): Promise<string> {
  if (!effort || !model) return effort ?? ''
  // CLI 已经说过这个模型不能调强度（自定义接口的模型常这样）：之后都不传
  if (noEffort.has(noEffortKey(id, model))) return ''
  const known = new Map<string, string[]>()
  for (const m of cachedModels(id, settings)?.models ?? []) if (m.efforts) known.set(m.id, m.efforts)
  for (const [k, v] of await knownCatalog(id, settings).catch(() => new Map<string, CatalogInfo>()))
    if (v.efforts) known.set(k, v.efforts)
  // 模型目录里的可选强度：CLI 没报告时用这个挡住模型不认的值；
  // API 设置里给这个模型配了映射时按映射到的模型算
  const catalog = await mergedModelCatalog().catch(() => [])
  const cs = cliSettings(settings ?? (await getSettings()), id)
  const hit = apiModelInfo(model, cs.api, catalog)
  const def = CLIS.find((c) => c.id === id)
  if (hit.matched && hit.entry) known.set(model, catalogEfforts(def, hit.entry.efforts))
  if (!known.size) return effort
  // 模型名可能写成完整的 id，也可能只有后半段（providers.json 里自己接的）
  const list = known.get(model) ?? known.get(model.slice(model.lastIndexOf('/') + 1))
  // 模型不认的强度换成最接近的那档（和设置页下拉里显示的一致），一档都不支持时不传
  return !list ? effort : clampEffort(def?.efforts.map((e) => e.id) ?? [], list, effort)
}

/**
 * 已经读过的模型列表（不触发读取）：执行任务时查上下文窗口用，不能为此再去跑一次 CLI。
 * settings 传这一轮的：同一个 CLI 可能正替好几家供应商跑，列表按这一轮那家的取；不给时用存着的设置最近读的那份
 */
export const cachedModels = (id: string, settings?: Settings) =>
  cache.get(settings ? cacheKey(id, cliSettings(settings, id).api) : (live.get(id) ?? `${id}|account`))?.data

/**
 * 清掉模型缓存。only 给出时只清这种登录方式的：切换登录方式只改 API 那边写进 CLI 配置的内容，
 * 账号的列表还能用，切回来时不用再等 CLI
 */
export function invalidateModels(id?: string, only?: 'account' | 'api') {
  if (!id) return cache.clear()
  const prefix = only ? `${id}|${only}` : `${id}|`
  for (const k of [...cache.keys()]) if (k.startsWith(prefix)) cache.delete(k)
}

export function modelsApi() {
  return new Hono().get('/:id/models', async (c) => {
    const id = c.req.param('id')
    if (!CLIS.some((x) => x.id === id)) return c.json({ error: t('未知的 Agent：{cli}', { cli: id }) }, 404)
    const auth = c.req.query('auth')
    const mode =
      auth === 'account' || auth === 'api'
        ? {
            authMode: auth as ModelsMode['authMode'],
            apiId: c.req.query('api') ?? '',
            apiProtocol: c.req.query('protocol') ?? '',
          }
        : undefined
    return c.json(await cliModels(id, c.req.query('refresh') === '1', mode))
  })
}

/**
 * Codex 的模型能不能开快速模式：model/list 里 serviceTiers 列了 priority（旧名 fast）就是能开，说明取它的 description（「2x speed, …」）。
 * 只有 ChatGPT 账号登录时才列，API 方式下没有这一项
 */
function codexFast(m: Record<string, any>): { note?: string } | undefined {
  const tiers: any[] = Array.isArray(m.serviceTiers) ? m.serviceTiers : []
  const tier = tiers.find((x) => x?.id === 'priority' || x?.id === 'fast')
  if (!tier && !(Array.isArray(m.additionalSpeedTiers) && m.additionalSpeedTiers.includes('fast'))) return undefined
  return typeof tier?.description === 'string' && tier.description ? { note: tier.description } : {}
}
