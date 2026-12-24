/**
 * 「哪家的哪个模型」怎么写成一个字符串（设计稿 4 期「供应商和 CLI 解绑」）。
 *
 * 角色、对话、节点、备用顺序、经验这些地方存的都是 `{ cli, model, effort }`，model 一直是字符串：
 * - `''`                         没选，用默认的
 * - `@high` / `@medium` / `@low`  跟随三档
 * - `<供应商 id>::<模型>`          指定哪家的哪个模型，用哪个 CLI 由面板按协议配（./route.ts）
 * - `opus` 这种裸模型名            老写法：跟着 cli（或默认 CLI）自己的设置走，行为不变
 * 供应商带在同一个字符串里，凡是传 `{ cli, model, effort }` 的地方不用再加字段，旧数据也不用逐个改。
 *
 * 供应商 id 是设置里那一项 API 的 id；`account:<CLI id>` 表示用这个 CLI 登录着的账号（订阅），
 * 这样三档里可以混着用：强档走 Codex 账号，中档弱档走 DeepSeek。
 *
 * 分隔符用 `::` 而且只认第一个：模型名里常有 `/` 和单个 `:`（Ollama 的 `llama3:8b`、OpenRouter 的 `x/y:free`）。
 * 这个文件不引用别的模块：shared/tasks/run.ts、shared/quota-resume.ts 要能被不经打包的脚本直接加载
 */

export const REF_SEP = '::'
const ACCOUNT = 'account:'
/** 供应商 id 只有字母数字和 `_ . -`（账号多一个 `account:` 前缀）：Bedrock 的 ARN（`arn:aws:bedrock:us-east-1::…`）里也有 `::`，不能当成供应商 */
const PROVIDER_ID = /^(?:account:)?[\w.-]+$/

export type RefTier = 'high' | 'medium' | 'low'

export type ModelRef =
  | { kind: 'default' }
  | { kind: 'tier'; tier: RefTier }
  /** 指定了供应商；account 有值时是这个 CLI 的账号登录，provider 就是 `account:<cli>` */
  | { kind: 'provider'; provider: string; model: string; account?: string }
  /** 老写法的裸模型名 */
  | { kind: 'plain'; model: string }

export function parseModelRef(model: string | undefined): ModelRef {
  const s = (model ?? '').trim()
  if (!s) return { kind: 'default' }
  if (s === '@high' || s === '@medium' || s === '@low') return { kind: 'tier', tier: s.slice(1) as RefTier }
  const at = s.indexOf(REF_SEP)
  if (at <= 0) return { kind: 'plain', model: s }
  const provider = s.slice(0, at).trim()
  const name = s.slice(at + REF_SEP.length).trim()
  if (!PROVIDER_ID.test(provider) || !name) return { kind: 'plain', model: s }
  return provider.startsWith(ACCOUNT)
    ? { kind: 'provider', provider, model: name, account: provider.slice(ACCOUNT.length) }
    : { kind: 'provider', provider, model: name }
}

/** 拼一个「哪家的哪个模型」；供应商为空时就是裸模型名（老写法） */
export const modelRef = (provider: string, model: string) =>
  provider && model ? `${provider}${REF_SEP}${model}` : model

/** 某个 CLI 登录着的账号当供应商用时的 id */
export const accountProvider = (cli: string) => `${ACCOUNT}${cli}`

/** 指定了供应商的写法（含账号） */
export const isProviderRef = (model: string | undefined) => parseModelRef(model).kind === 'provider'

/** 去掉供应商，只留模型名；档位、空值原样返回。界面上「只要短名」的地方用 */
export function bareModel(model: string | undefined) {
  const r = parseModelRef(model)
  return r.kind === 'provider' ? r.model : (model ?? '').trim()
}

/**
 * 一次实际运行「是谁家的哪个模型」的键：备用顺序记「用过了哪些」、临时改道记「从哪换走」都按它比。
 * 走供应商的不带 CLI（同一家换个 CLI 跑还是同一家），用账号的带上是哪个 CLI 的账号。
 * model 传去掉 CLI 前缀（`deepseek/`）后的名字
 */
export const runKey = (r: { cli: string; api: string; model: string }) =>
  modelRef(r.api || accountProvider(r.cli), r.model || '*')

/** 键里是哪一家 */
export const keyProvider = (key: string) => {
  const at = key.indexOf(REF_SEP)
  return at > 0 ? key.slice(0, at) : ''
}
