/**
 * 本机 CLI 注册表。CLI 的一切差异都写在定义里（怎么拼参数、怎么解析输出、支持哪些能力、Skill 和说明文件在哪），
 * 面板其他地方按定义里的能力走，不按 CLI 的名字分支。
 *
 * 所有 CLI（含 Claude Code、Codex）都是一份 JSON 配置（格式见 shared/cli-spec.ts 和 docs/cli-config.md）：
 * - 内置：放在 shared/clis/ 下，在下面的 BUILTIN_SPECS 里引入，再在 shared/locales/en/ 里补上文案的英文（也可以写在配置的 i18n 里）
 * - 用户自己加：放在数据目录的 config/clis/ 下，面板启动时读取，不用改代码
 * Claude Code 和 Codex 的协议差别较大，配置里写 rpc.kind 为 claude、codex，由 server/exec/rpc/ 下的适配器处理；
 * 其余 CLI 的常驻协议直接写在配置里。
 *
 * CLI 都用「非交互 + 结构化输出」模式运行；常驻协议的任务描述走协议，其余 CLI 从 stdin 传入，
 * 避免长文本、换行和引号在不同系统的命令行里转义出错。
 */
import { t } from './i18n.ts'
import { CliSpec, specToDefinition, type CliSpecInput, type ModelSwitch, type RpcSpecInput } from './cli-spec.ts'
import claude from './clis/claude.json'
import codex from './clis/codex.json'
import commandcode from './clis/commandcode.json'
import pi from './clis/pi.json'

/** 内置 CLI 的配置文件，界面上按这个顺序排 */
const BUILTIN_SPECS = [claude, codex, commandcode, pi]
export interface PermissionOption {
  id: string
  label: string
  hint: string
  /**
   * 选了这一档时，CLI 仍然发来的确认请求由面板直接允许（问题照常弹出）：
   * 例如 Claude Code 跳过确认后，删除工作目录、Windows 路径这类自带安全检查仍会要确认
   */
  autoAllow?: boolean
  /**
   * 选了这一档时，CLI 发来的命令只有认得出是只读的才自动放行，改文件、联网、别的认不出的都先问用户。
   * 其余档位是「默认放行，只有删除、推送这类才问」（用户 2026-12-21）；特意选了「只读」的人不会想到命令能越过沙箱改文件（用户 2026-12-23）。
   * 怎么用见 server/grants/mode.ts
   */
  askWrites?: boolean
  /** 这一档能执行命令、但 CLI 自己没有确认环节，也没有面板能接的确认（Pi）：选供应商、换备用时要让用户知道，见 shared/providers/consent.ts */
  noAsk?: boolean
}

export interface BuildOptions {
  model: string
  /** 走协议的 CLI 开会话前发的请求：告诉它这一轮按项目带的技能在哪（CLI 定义的 runSkills.rpc，已填好路径） */
  skillsRpc?: { method: string; params: unknown }
  /** 思考强度，取值见各 CLI 的 efforts；为空不传 */
  effort?: string
  permission: string
  extraArgs: string[]
  /** 续接的会话 id；为空表示新会话 */
  resume?: string
  /** 追加的系统提示词（只有支持的 CLI 会用到，其余拼进任务描述） */
  systemPrompt?: string
  /** systemPrompt 已经写成文件、这里放的是路径（CLI 定义里有 systemPromptFileFlag 时由 invoke 写） */
  systemPromptFile?: boolean
  /**
   * 系统提示词通过 mod / 插件文件追加时的文件路径（Command Code 的 `--mod`）：
   * 由面板生成，内容是「回复正文和思考过程用哪种语言」的规则
   */
  systemPromptModPath?: string
  maxTurns?: number
  /** 工作目录之外还允许读写的目录（例如附件所在的目录） */
  addDirs?: string[]
  /** 还没开独立分支、现在不能改文件：能按名字关掉工具的 CLI 把改文件的工具关掉 */
  noEdit?: boolean
  /** CLI 自带的子代理开着（全能对话，shared/parent-modes 的 nativeAgents）：能按名字关工具的 CLI 不再关它们 */
  nativeAgents?: boolean
  /**
   * 只要一段文字的一次性小活（例如起对话标题）：能关掉全部工具、换成极简系统提示的 CLI 就这样跑，
   * 省掉每次上万 token 的工具定义和 CLI 自带的长系统提示
   */
  textOnly?: boolean
  /**
   * 从 resume 的会话分叉出一个新会话（原会话不动）；给了 turn 时只保留到那一轮（含）：
   * Codex 用 turn id，Claude Code 用那一轮最后一条回复的 uuid；
   * before 是要丢掉的第一轮的 id，分叉到它之前（Pi 用那一轮用户消息的 entryId）
   */
  fork?: { turnId?: string; end?: string; before?: string }
  /** 设置里各个开关的状态（含默认值）、下拉选项选中的值，参数规则用「opt.<id>」判断、「{opt.<id>}」取值 */
  options?: Record<string, boolean | string>
  /** 对话的标题：能给会话起名的 CLI 用它（例如 Pi 的 --name），在 CLI 自己的会话列表里认得出来 */
  title?: string
  /** 项目设置里对这个 CLI 的信任选择（见 shared/cli/trust.ts）；不传就跟随 CLI 自己保存的决定 */
  trust?: 'approve' | 'deny'
  /** 不是普通的一轮对话：压缩上下文，或者审查代码 */
  op?: { kind: 'compact' } | { kind: 'review'; target: ReviewTarget }
  /** 上下文达到这么多 token 时自动压缩（Codex 的 model_auto_compact_token_limit） */
  autoCompactTokens?: number
  /** 设置里手动改过的上下文窗口和最大输出（token）；自动时为空，不传，让 CLI 用模型自己的 */
  contextWindow?: number
  maxOutput?: number
  /** 本机装的 CLI 版本（读得到时）：参数规则按 minVersion 跳过老版本不认的参数 */
  cliVersion?: string
}

/** 审查什么：未提交的改动、和某个分支的差异，或者按说明审查 */
export type ReviewTarget =
  { type: 'uncommitted' } | { type: 'base'; branch: string } | { type: 'custom'; instructions: string }

/** 设置里给用户的开关或下拉选项（见 cli-spec.ts 的 options）：写了 choices 的是下拉，值是选中的 id */
export interface CliOption {
  id: string
  label: string
  /** 标题下一行的短说明；有它时 hint 只放问号里 */
  desc: string
  hint: string
  default: boolean | string
  env: Record<string, string>
  choices: { id: string; label: string }[]
}

export type ModelTier = 'high' | 'medium' | 'low'

/** 模型档位：Agent 可以只选档位，执行时换成当前 CLI 在设置里对应的模型 */
export const MODEL_TIERS: { id: ModelTier; label: string; hint: string }[] = [
  { id: 'high', label: t('高'), hint: t('复杂任务、架构设计') },
  { id: 'medium', label: t('中'), hint: t('日常开发') },
  { id: 'low', label: t('低'), hint: t('简单改动、速度优先') },
]

export interface CliDefinition {
  id: string
  name: string
  /** 默认可执行文件名；可以在设置里改成完整路径 */
  command: string
  versionArgs: string[]
  /**
   * 模型建议；用户仍可以手填任意模型名。
   * efforts 是 CLI 报的这个模型支持的思考强度，不给表示不知道（按 CLI 的全部列）
   */
  models: {
    id: string
    label: string
    isDefault?: boolean
    defaultEffort?: string
    efforts?: string[]
    origin?: 'cli' | 'config'
    /** 能开快速模式（账号登录时 CLI 报的），见 CliModel.fast */
    fast?: { note?: string }
  }[]
  /** 支持的思考强度（从低到高）；为空表示不支持。off 是「关掉思考」那一档，见 cli-spec.ts */
  efforts: { id: string; label: string; off?: boolean; env?: Record<string, string> }[]
  /** 思考强度跟着模型走（模型目录/配置里这个模型有哪些就能选哪些），不按上面的全局列表过滤 */
  effortsFromModel?: boolean
  /** 高 / 中 / 低三档默认对应的模型和思考强度，设置里可以改 */
  tiers: Record<ModelTier, { model: string; effort: string }>
  permissions: PermissionOption[]
  defaultPermission: string
  /** 是否支持 --append-system-prompt 这类参数 */
  systemPromptFlag: boolean
  /**
   * 系统提示词能直接传文件时用的参数（值写成文件路径）：Pi 的 --append-system-prompt 会读文件内容，
   * 传路径就不用把多行提示词塞进参数里（Windows 上的参数不能带换行，见 process.ts）
   */
  systemPromptFileFlag?: string
  /**
   * 系统提示词只能靠 mod / 插件追加（Command Code 的 `--mod`）：面板写一个只追加「回复语言」规则的 mod，
   * 参数里传路径（`{systemPromptModPath}`）
   */
  systemPromptMod?: boolean
  /** 会话的系统提示词定死在第一轮，续接时传新的不生效（Codex）：变了的段落由面板补进消息，见 cli-spec.ts */
  systemPromptPinned?: boolean
  /** 非交互执行的参数（不含任务描述，任务描述走 stdin） */
  buildArgs: (o: BuildOptions) => string[]
  installHint: string
  /** 用 npm 全局安装的包名；设置里的「安装 / 卸载」按钮用它 */
  npmPackage: string
  /** 以前用过的 npm 包名：安装新包前先卸掉，否则两个包提供同一个命令时 npm 会报 EEXIST */
  npmRenameFrom?: string[]
  docsUrl: string
  /** 自带的待办 / 计划会被面板解析显示（见 CliSpec.todos） */
  todos?: boolean
  /** 模型列表是运行 CLI 读出来的（界面上叫「{cli} 读取」）；否则叫「{cli} 内置」 */
  modelsRead?: boolean
  /** Homebrew 的包（brew install 的参数） */
  brew?: string[]
  /** 官方原生安装方式（见 CliSpec.native） */
  native?: {
    bin: string
    data: string
    install: { unix: string[]; windows: string[] }
    update: string[]
    release?: { base: string; setup: string[] }
  }
  /**
   * 怎么调用：stdin 是任务描述从 stdin 传入、stdout 一行一个 JSON 事件、进程一轮后退出；
   * rpc 是常驻的双向协议（Codex 的 app-server、Command Code 的 --rpc、Claude Code 的 stream-json、Pi 的 --mode rpc），
   * 具体怎么写见 rpc
   */
  protocol: 'stdin' | 'rpc'
  /** 常驻协议怎么握手、开始一轮、插话、判断结束；protocol 为 rpc 时必填 */
  rpc?: RpcSpecInput
  /**
   * 会话不支持中途换思考强度：换了强度也要开新会话，把之前的对话带过去。
   * 例如 Command Code 的强度是启动参数，续接旧会话时换了强度会接不上。
   */
  effortBoundSession?: boolean
  /** 会话中途能不能换模型：换了模型仍然续接原来的会话，历史里的工具调用和结果都在，见 cli-spec.ts 的 ModelSwitch */
  modelSwitch?: ModelSwitch
  /**
   * 会话能在别的目录里续接：中途开了独立分支、换了目录也照样 --resume 原来的会话，不用丢掉重开。
   * 例如 Claude Code（2.1.316 实测：会话按 id 全局找，续接后工作目录是这次启动的目录）。
   * 不写时按「会话按目录存」处理，换了目录就开新会话、带上之前的对话（Pi 会停下来问要不要分叉）
   */
  resumeAnyDir?: boolean
  /** stdout 的解析：内置解析器的名字，或者配置文件里的事件映射（protocol 为 stdin、rpc 时用） */
  parser: string | import('./cli-spec.ts').OutputSpec
  /** 执行中能插话 */
  steer: boolean
  /**
   * 没有插话协议，但能用面板的 MCP 工具（read_user_notes）取执行中的补充：
   * 补充直接记进对话并登记给正在跑的调用，模型取走时交给它；没取走的这一轮结束后立刻接着处理
   */
  notes: boolean
  /**
   * 回复完不关进程，下一条消息交回同一个进程开下一轮（面板保活）。
   * 与 notes 无关：常驻协议的 CLI 都应该开，否则每轮重启 + 恢复会话，首字延迟明显
   */
  keepAlive: boolean
  /** 压缩上下文：native 走协议，slash 发「/compact」，summary 让它写摘要、下一轮开新会话 */
  compact: 'native' | 'slash' | 'summary'
  /** 审查改动：native 走 CLI 的审查模式，prompt 按审查要求跑一轮 */
  review: 'native' | 'prompt'
  /**
   * 会话分叉：turn 能截到某一轮（Codex），end 能截到某条回复（Claude Code），
   * before 能分叉到某一轮之前（Pi，按要丢掉的第一轮），latest 只能从最后分叉，none 不能
   */
  fork: 'turn' | 'end' | 'before' | 'latest' | 'none'
  /** 自动压缩：config 是告诉 CLI token 数（Codex），env 是用环境变量告诉百分比，panel 是面板在一轮结束后压缩 */
  autoCompact: 'config' | 'env' | 'panel'
  autoCompactEnv?: string
  /** 自家模型（正则）：没亲手选过压缩百分比时，这些模型由 CLI 自己决定什么时候压缩（shared/models/auto-compact.ts） */
  autoCompactOwn?: string
  /** 会话里认识「/命令」「/Skill」，原样发过去；否则面板展开成普通要求 */
  slash: boolean
  /** 会话里自己就有的内置命令（slash 为 true 时才用到）：面板的同名内置命令原样发过去，不再展开 */
  nativeCommands?: string[]
  /** 手动设的上下文窗口、最大输出用哪个环境变量告诉 CLI；没有的项 CLI 不接受，只用于面板估算 */
  limitEnv?: { context?: string; maxOutput?: string }
  /** 长上下文靠模型名后缀开（见 cli-spec 的 longContext） */
  longContext?: { suffix: string; min: number; models?: string }
  /** buildArgs 里会把这几项写成参数（BuildOptions 的 contextWindow、maxOutput） */
  limitArgs?: ('context' | 'maxOutput')[]
  /** 手动设的上下文窗口、最大输出写进 CLI 配置文件的哪里（这一轮里临时加上），见 cli-spec.ts 的 features.limitFile */
  limitFile?: { file: string; at: string; context?: string; maxOutput?: string }
  /** 账号额度：query、control 能主动查（RPC / 控制协议），push 执行时才报告，none 没有 */
  limits: 'query' | 'control' | 'push' | 'none'
  /** CLI 自己报费用；不报的要在模型目录里填单价才算得出费用（见 cli-spec 的 features.cost） */
  cost: boolean
  /** 一条回复里的几个工具调用能不能照收（见 cli-spec 的 features.parallelTools）；不是 no 的提示词里提一句并行发 */
  parallelTools?: 'yes' | 'no' | 'unknown'
  /** 最终答复在这一轮所有工具调用（含 end_turn）之后（见 cli-spec 的 features.finalAfterTools） */
  finalAfterTools?: boolean
  /** 输出到一半停住多少秒算卡住（见 cli-spec 的 features.stallSec），不写按 stall-watch.ts 的默认 */
  stallSec?: number
  /** 项目里每次启动会读的说明文件；第一个是还没有文件时新建的那个 */
  docs: string[]
  /** 项目设置里说明文件那一页的说明 */
  docsNote: string
  /** 用户目录里的全局说明文件（所有项目都读），设置的「部署」页往这里写；为空表示不支持 */
  globalDoc?: string
  /**
   * 全局说明文件里把另一个文件并进来的写法，{path} 换成那个文件的路径（Claude Code 的 `@{path}`）。
   * 「挂载到 Agent」有它就用导入（确定生效），没有就只能写一段话叫 Agent 去读（shared/mounts/block.ts）
   */
  globalDocImport?: string
  /** 有内容时顶替 globalDoc 的文件（Codex 的 AGENTS.override.md），见 cli-spec */
  globalDocOverride?: string
  /** 「挂载到 Agent」把技能和工具指过来的写法，见 shared/mounts/pointer-schema.ts */
  mount?: import('./mounts/pointer-schema.ts').CliMount
  /** 自带的能力（例如 image），见 cli-spec 的 builtinCaps */
  builtinCaps?: string[]
  /** 会话栏「上下文」细分里 CLI 自己那部分的估计值和读说明文件的方式（见 shared/context-breakdown.ts） */
  context?: Partial<import('./context-breakdown.ts').CliContextBase>
  /**
   * Skill 目录：user 相对用户目录（~ 开头，可以用 ${ENV:-默认值}），repo 相对项目目录。
   * install：「安装到 Agent」把技能装到哪（用户点了才写，面板自己从不往这里放），不写就用 user[0]；
   * 一个目录被哪些 Agent 读由各定义的 user 和 install 反查（shared/skills/agent-dirs.ts）
   */
  skills: { user: string[]; repo: string[]; install?: string }
  /** 自定义命令的目录和格式 */
  commands: { user: string[]; repo: string[]; format: 'md' | 'toml'; prefix: string }
  /** 界面上的标识色 */
  color: string
  /** 设置里环境变量的示例 */
  envExample: string
  /** 每次运行都加的环境变量，用户在设置里写的同名变量优先 */
  env?: Record<string, string>
  /** env 里每个变量在设置页显示的中文名和说明（变量名放问号里，见 cli-spec.ts 的 envNotes） */
  envNotes?: Record<string, { label: string; hint: string }>
  /** stderr 里和失败无关的提示行（见 cli-spec.ts 的 stderrNoise）：失败原因里的 stderr 尾巴去掉这些行 */
  stderrNoise?: RegExp[]
  /** 自动压缩抖动的报错（见 cli-spec.ts 的 compactThrash）：认出来时在原会话里续一轮，再失败才报失败 */
  compactThrash?: RegExp
  /** 设置里给用户的开关（见 cli-spec.ts 的 options）：打开时加上 env，参数规则用「opt.<id>」判断 */
  options?: CliOption[]
  /** CLI 自己配置文件里的设置项（见 shared/cli/config-settings.ts）：设置页直接读写，终端里的 CLI 也会变 */
  configSettings?: import('./cli/config-settings.ts').ConfigSetting[]
  /** 从哪里读可用模型：codex（app-server）、commandcode（安装包里的模型目录）、pi（pi --list-models）、claude（配置和环境变量）；为空时只用 models 里写的 */
  modelsFrom: string
  /** 只读的权限：在用户的项目里只分析不改文件时用（例如优化说明文件）；为空时用设置里的权限 */
  readOnly: string
  /** 账号和 API：怎么登录、凭据存在哪、怎么改用 API（见 shared/accounts.ts） */
  auth?: import('./accounts.ts').CliAuth
  /** 怎么把面板的工具（MCP）交给它，见 cli-spec.ts 的 mcp；没有时用不了 UI 设计的 AI */
  mcp?: import('./cli-spec.ts').McpSpec
  /** 钩子：结束前怎么问面板（见 shared/hooks/index.ts）；没有时只用一轮结束后的提醒兜底 */
  hooks?: import('./hooks/index.ts').HooksSpec
  /** 能不能只挂面板的 MCP 服务（见 shared/tool-gateway/takeover-spec.ts）；没有时按不能 */
  takeover?: import('./tool-gateway/takeover-spec.ts').CliTakeover
  /** 项目信任：只在信任后才读的项目文件（见 shared/cli/trust.ts）；没有时项目设置里不显示信任选项 */
  trust?: import('./cli/trust.ts').CliTrust
  /** 用户自己装的 MCP 工具存在哪（「MCP 工具」页读写）；没有时不管 */
  mcpStore?: import('./cli-spec.ts').McpStore
  /** 启动新会话前探测项目里的远程 MCP（见 server/exec/mcp-probe.ts）；没有时不探测 */
  mcpProbe?: import('./cli-spec.ts').McpProbe
  packages?: import('./cli-spec.ts').CliPackages
  /** 每轮怎么带上按项目的技能（见 cli-spec.ts 的 RunSkills）；没有时在提示里列出技能路径 */
  runSkills?: import('./cli-spec.ts').RunSkills
  /** 来自配置文件（不是写在代码里的） */
  spec?: boolean
  /** 用户放在数据目录里的配置（不是面板内置的） */
  user?: boolean
  /** 这个 CLI 正在用 API 方式：模型只能从 API 配置里选，配置文件里的其他模型不再列出来 */
  apiMode?: boolean
}

export const CLIS: CliDefinition[] = BUILTIN_SPECS.map((s) => specToDefinition(s as CliSpecInput))

export const getCli = (id: string) => CLIS.find((c) => c.id === id)

/** CLI 里「关掉思考」那一档的 id；没有这一档时是 undefined */
export const offEffort = (def: Pick<CliDefinition, 'efforts'> | undefined) => def?.efforts.find((e) => e.off)?.id

/** 是不是「关掉思考」那一档；按 CLI 定义判断，不按档位名字 */
export const isOffEffort = (def: Pick<CliDefinition, 'efforts'> | undefined, effort: string | undefined) =>
  !!effort && effort === offEffort(def)

type Env = Record<string, string | undefined>

/**
 * 这一轮的强度要加的环境变量（定义里那一档的 env，例如 Claude Code 关思考）。
 * 两边都是 JSON 对象时合并（用户自己在 CLAUDE_CODE_EXTRA_BODY 里写的别的字段不能被整个顶掉），否则这一档的值为准
 */
export function effortEnv(def: Pick<CliDefinition, 'efforts'> | undefined, effort: string | undefined, env: Env): Env {
  const add = effort ? def?.efforts.find((e) => e.id === effort)?.env : undefined
  if (!add) return env
  const out: Env = { ...env }
  for (const [k, v] of Object.entries(add)) out[k] = mergeJson(out[k], v)
  return out
}

const asObject = (s: string | undefined) => {
  try {
    const v: unknown = s ? JSON.parse(s) : undefined
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

function mergeJson(old: string | undefined, add: string) {
  const a = asObject(old)
  const b = asObject(add)
  return a && b ? JSON.stringify({ ...a, ...b }) : add
}

/**
 * 模型目录里的可选强度换成这个 CLI 能选的：只留 CLI 认识的 id；
 * 目录只记思考的各档，模型能思考（列了档位）且 CLI 有「关」这一档时补上，不然选了「关」也会被换成最近的思考档
 */
export function catalogEfforts(def: Pick<CliDefinition, 'efforts'> | undefined, efforts: string[]) {
  const allowed = def?.efforts.map((e) => e.id) ?? []
  const list = allowed.length ? efforts.filter((e) => allowed.includes(e)) : efforts
  const off = offEffort(def)
  return off && list.length && !list.includes(off) ? [off, ...list] : list
}

/** 执行中的补充能不能交给正在跑的 CLI：有插话协议，或者没有协议但能用面板的 MCP 工具取（见 notes） */
export const steerable = (cli: string | undefined) => {
  const def = cli ? getCli(cli) : undefined
  return !!def && (def.steer || def.notes)
}

/**
 * 换上用户自己加的 CLI（数据目录 config/clis/ 下的配置）：服务端启动和重新读取时调用，页面从接口拿到后也调一遍。
 * 之前加的先去掉（配置文件可能删了）；和内置的 id 相同的不加。返回加不进来的原因
 */
export function registerCliSpecs(specs: unknown[]): { index: number; error: string }[] {
  for (let i = CLIS.length - 1; i >= 0; i--) if (CLIS[i].user) CLIS.splice(i, 1)
  const errors: { index: number; error: string }[] = []
  specs.forEach((raw, index) => {
    const p = CliSpec.safeParse(raw)
    if (!p.success) {
      // 没写的字段 zod 报的是 expected string, received undefined，看不出是漏写，单独说成缺少
      const at = (path: PropertyKey[]) =>
        path.reduce<unknown>(
          (o, k) => (o && typeof o === 'object' ? (o as Record<PropertyKey, unknown>)[k] : undefined),
          raw,
        )
      const missing = p.error.issues.filter((i) => i.path.length > 0 && at(i.path) === undefined)
      const other = p.error.issues.filter((i) => !missing.includes(i))
      const parts = [
        ...(missing.length ? [t('缺少字段 {f}', { f: missing.map((i) => i.path.join('.')).join('、') })] : []),
        ...other.map((i) => `${i.path.join('.')} ${i.message}`),
      ]
      errors.push({ index, error: parts.join('；') })
      return
    }
    if (getCli(p.data.id)) {
      errors.push({ index, error: t('和已有的 Agent 重名') })
      return
    }
    CLIS.push({ ...specToDefinition(p.data), user: true })
  })
  return errors
}

/** 命令行里的一个参数：有空白或引号时加引号 */
export const quoteArg = (t: string) => (/[\s"]/.test(t) ? JSON.stringify(t) : t)

/** 复制出来的完整命令：任务描述通过 stdin 传入，所以写成管道形式 */
export const commandText = (argv: string[]) => `echo "${t('<任务描述>')}" | ${argv.map(quoteArg).join(' ')}`
