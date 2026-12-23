import { t } from '../i18n.ts'
import type { HookEventName, HooksData } from './defs.ts'

/**
 * 面板自带的钩子（ADR 0049）：可以开关、看说明、改几个参数，不能删、不能改逻辑。开关可以按项目单独设（覆盖全局）。
 * 从 hook-defs.ts 拆出来：第四期加了一批守卫，清单和参数说明放在一起好对照
 */

/** 内置钩子的参数：list 一行一项（命令前缀、路径通配），number 一个数 */
export interface BuiltinParam {
  key: string
  kind: 'list' | 'number'
  label: () => string
  hint: () => string
  default: string[] | number
  /** number 的取值范围，不写是 1 到 100 */
  min?: number
  max?: number
}

/**
 * 档位（借鉴 ECC 的钩子档位，设计稿 designs/ECC借鉴-配置安全扫描与钩子档位-设计稿.md §2）：
 * 每个内置钩子写「从哪一档开始开」，选档位就是一次把所有内置钩子摆成那一档的样子。
 * 精简只留关掉会出错、会闯祸的；标准再加省 token、提节奏的提醒（就是原来的默认值）；严格全开，适合弱模型、重要项目
 */
export const HOOK_TIERS = ['minimal', 'standard', 'strict'] as const
export type HookTier = (typeof HOOK_TIERS)[number]
export const DEFAULT_TIER: HookTier = 'standard'

export interface BuiltinHook {
  id: string
  event: HookEventName
  name: () => string
  description: () => string
  /** 从哪一档开始开 */
  tier: HookTier
  /** 标准档下开不开（由 tier 推出来，和档位是同一个事实源） */
  defaultOn: boolean
  params?: BuiltinParam[]
}

/** 这一档开不开这个钩子 */
export const tierOn = (tier: HookTier, h: Pick<BuiltinHook, 'tier'>) =>
  HOOK_TIERS.indexOf(h.tier) <= HOOK_TIERS.indexOf(tier)

const extraCommands = (hint: () => string): BuiltinParam => ({
  key: 'extra',
  kind: 'list',
  label: () => t('另外拦下的命令'),
  hint,
  default: [],
})

const DEFS: Omit<BuiltinHook, 'defaultOn'>[] = [
  {
    id: 'keep-going',
    event: 'turn.beforeEnd',
    name: () => t('没做完不收尾'),
    description: () =>
      t(
        '计划没做完、子对话请求收尾还没处理、子对话做完了却没请父对话收尾、没列计划却做了一半就要结束时，在同一轮里拦住让它接着做（Chat 页一问一答不拦）',
      ),
    tier: 'minimal',
  },
  {
    id: 'steer-handoff',
    event: 'turn.beforeEnd',
    name: () => t('插话要有着落'),
    description: () =>
      t(
        '名下派过子对话的父对话，执行中收到用户插话后既没转给子对话（send_to_conversation 带上这条的 quote），也没在 end_turn 里交代是自己的事，就要结束时，拦一次问清楚（只问一次，随「没做完不收尾」一起生效）',
      ),
    tier: 'minimal',
  },
  {
    id: 'restore-plan',
    event: 'context.restored',
    name: () => t('压缩后补回计划'),
    description: () => t('压缩上下文之后，把当前计划和进度、派单的目标、在等什么补给模型，免得它忘了做到哪'),
    tier: 'minimal',
  },
  {
    id: 'read-only-guard',
    event: 'tool.before',
    name: () => t('只读身份守卫'),
    description: () =>
      t(
        '调研、评审、排查分析这类只读的角色，以及只统筹不动手的父对话，要改文件时直接拒绝并说明原因；项目 .tmp/ 和系统临时目录里的临时文件放行',
      ),
    tier: 'minimal',
    params: [extraCommands(() => t('只读角色另外不许跑的命令前缀，一行一个，例如 make deploy'))],
  },
  {
    id: 'push-guard',
    event: 'tool.before',
    name: () => t('推送授权守卫'),
    description: () =>
      t(
        '按项目的「推送到远端」设置和这个对话的授权拦 git push、合并 PR：没授权先让它调 ask_push，用户拒绝过、项目不推送、子对话和子任务都直接拒绝并说明原因',
      ),
    tier: 'minimal',
  },
  {
    id: 'bug-diagnosis-guard',
    event: 'tool.before',
    name: () => t('Bug 先诊断守卫'),
    description: () =>
      t('父对话派来的 Bug：诊断报告还没被用户确认就改文件、或者改到确认方案以外的文件时拒绝，免得改完收尾时才被打回'),
    tier: 'minimal',
  },
  {
    id: 'design-guard',
    event: 'tool.before',
    name: () => t('方案先确认守卫'),
    description: () => t('方案子对话：文档定稿还没被用户确认就改文件、或者写了定稿以外的文件时拒绝'),
    tier: 'minimal',
  },
  {
    id: 'danger-guard',
    event: 'tool.before',
    name: () => t('危险命令守卫'),
    description: () =>
      t(
        '拦下不可挽回的命令：递归删除根目录、家目录、项目、面板数据目录，原分支上 reset --hard / clean / 撤销整个工作区（git、P4 都算），p4 obliterate，强推，删主干分支',
      ),
    tier: 'minimal',
    params: [extraCommands(() => t('另外当成危险命令拦下的命令前缀，一行一个，例如 docker system prune'))],
  },
  {
    id: 'search-spec-guard',
    event: 'tool.before',
    name: () => t('搜索规范'),
    description: () =>
      t(
        '不按面板搜索规范写的搜索命令直接退回、不执行，并告诉 Agent 按规范该怎么写：只用 rg（grep 搜文件、find、Get-ChildItem -Recurse、Select-String、findstr 这类不认面板的排除配置）；起点不是盘符根、用户目录或项目上层；从项目根搜要带文件类型；不加 -r、--no-ignore、2>/dev/null（只差 2>/dev/null 一处的照跑，事后提醒一句）；不在磁盘上翻找程序。规范正文在每个对话开始时跟角色设定一起交给 Agent；用户要求用别的写法时 Agent 会弹卡请用户放行一次',
      ),
    tier: 'minimal',
  },
  {
    id: 'long-command-guard',
    event: 'tool.before',
    name: () => t('长命令转后台'),
    description: () =>
      t(
        '完整测试、端到端、界面检查、开发服务器、UE 编译打包、整份装依赖、项目测试步骤里标了合并时编译或超时 3 分钟以上的命令这类长命令放在前台跑时拒绝，让它交给面板的后台命令：执行中发来的消息不用等它跑完，跑完只推回错误、警告和结尾，完整日志存文件',
      ),
    tier: 'standard',
    params: [
      {
        key: 'extra',
        kind: 'list',
        label: () => t('另外算长命令的命令前缀'),
        hint: () => t('一行一个，例如 npm run build、cargo test'),
        default: [],
      },
    ],
  },
  {
    id: 'skill-reread-guard',
    event: 'tool.before',
    name: () => t('技能不重复读'),
    description: () =>
      t(
        '同一个会话里把已经完整读过、内容没变的技能文件再整份读一遍时拒绝一次（同一份技能的两处副本也算），说明内容还在上下文里；压缩上下文后、再读一次就放行',
      ),
    tier: 'minimal',
  },
  {
    id: 'big-read-guard',
    event: 'tool.before',
    name: () => t('读大文件前拦一下'),
    description: () =>
      t(
        '整份读超过大小的文本文件（读文件工具不带分段参数，或单独一条 cat / Get-Content）时拒绝一次，让它先搜再按行读、只读结尾，或派子任务去读；同一个文件再读一次就放行',
      ),
    tier: 'standard',
    params: [
      {
        key: 'kb',
        kind: 'number',
        label: () => t('超过多少 KB 算大文件'),
        hint: () => t('默认 64；0 表示不拦'),
        default: 64,
      },
    ],
  },
  {
    id: 'test-scope-guard',
    event: 'tool.before',
    name: () => t('测试步骤归属守卫'),
    description: () => t('项目里设成「合回后由父对话跑」的测试步骤，子对话在独立分支里跑时拒绝'),
    tier: 'minimal',
  },
  {
    id: 'ue-automation-guard',
    event: 'tool.before',
    name: () => t('UE 自动化测试守卫'),
    description: () =>
      t(
        'UE 项目不跑引擎的 Automation RunTests、Gauntlet 自动化测试：Agent 跑时拒绝，让它验证到编译为止，要看功能是否正常改写 GameTest 脚本跑（UE 插件第一次跑时弹授权卡）；用户要求跑时 Agent 会弹卡请用户放行一次',
      ),
    tier: 'minimal',
  },
  {
    id: 'shared-doc-guard',
    event: 'tool.before',
    name: () => t('共用文档删除守卫'),
    description: () =>
      t(
        'P4 / SVN 各分支共用文档根时，Agent 要删里面的模块文档先拦下：别的分支也有的只从「分支」列表里去掉本分支，确实要删时弹卡请你确认',
      ),
    tier: 'minimal',
  },
  {
    id: 'secret-guard',
    event: 'tool.before',
    name: () => t('凭据守卫'),
    description: () =>
      t('往项目文件里写像是真实密钥、令牌、私钥的内容时拒绝，让它改成从环境变量读；本机的 .env 这类文件放行'),
    tier: 'minimal',
    params: [
      {
        key: 'allow',
        kind: 'list',
        label: () => t('可以写凭据的文件'),
        hint: () => t('相对项目根的路径通配，一行一个；.env、.env.* 已经放行'),
        default: [],
      },
    ],
  },
  {
    id: 'worktree-guard',
    event: 'tool.before',
    name: () => t('独立分支越界守卫'),
    description: () => t('子对话在自己的独立分支里，要改分支目录以外的文件（比如原仓库里的）时拒绝'),
    tier: 'minimal',
  },
  {
    id: 'panel-files-guard',
    event: 'tool.before',
    name: () => t('面板文件守卫'),
    description: () =>
      t(
        '读写面板自己的源码、数据目录里的设置和对话记录时拒绝，让它照工具返回的说明做；项目本身就是面板仓库时只拦数据目录',
      ),
    tier: 'minimal',
  },
  {
    id: 'panel-port-guard',
    event: 'tool.before',
    name: () => t('面板接口守卫'),
    description: () =>
      t(
        'Agent 用 curl、Invoke-WebRequest、python -c 这类命令访问面板自己正在用的端口时拒绝，指到对应的面板工具；授权卡和「我不在」只能你自己在页面上点。别的端口、认不准的不拦',
      ),
    tier: 'minimal',
  },
  {
    id: 'temp-file-guard',
    event: 'tool.before',
    name: () => t('临时文件位置守卫'),
    description: () => t('往盘符根目录、面板的数据目录里写文件时拒绝，说明临时文件该放到项目的 .tmp/ 或系统临时目录'),
    tier: 'strict',
    params: [
      {
        key: 'allow',
        kind: 'list',
        label: () => t('另外允许写的目录'),
        hint: () => t('绝对路径，一行一个'),
        default: [],
      },
    ],
  },
  {
    id: 'p4-auto-open',
    event: 'tool.before',
    name: () => t('P4 改前自动签出'),
    description: () =>
      t(
        'P4 项目里 Agent 改已有文件前，面板先 p4 edit 进默认 changelist；新建的文件写完后 p4 add，补丁和命令删掉、改名的登记成 p4 delete / p4 move（只改 P4 的记录，不更新也不提交）。已经在你某个 pending 里的文件留在原处，项目外的文件不管',
      ),
    tier: 'minimal',
  },
  {
    id: 'baseline-outside-vcs',
    event: 'tool.before',
    name: () => t('版本管理外的文件改前留底'),
    description: () =>
      t(
        'Agent 第一次改版本管理外的文件（项目外的文档、没进库的文件）前，面板先存一份原样；交给评审的差异带上这些文件和原样的对比。只用来看差异，不会拿它还原文件',
      ),
    tier: 'minimal',
  },
  {
    id: 'read-before-edit',
    event: 'tool.before',
    name: () => t('改之前先看过'),
    description: () =>
      t(
        '要改一个已有的文件，这个对话（压缩之后算起）却没读过、没搜到过它时拦一次，让它先看要改的位置；同一个文件再改一次就放行。改文件工具和 sed -i 都算',
      ),
    tier: 'strict',
  },
  {
    id: 'check-config-guard',
    event: 'tool.before',
    name: () => t('不许改检查配置'),
    description: () =>
      t(
        '要改 lint、格式化、tsconfig、测试框架这类检查配置时拦一次，让它先改代码、别为了通过去放宽检查；确实要改的说明原因后再改一次就放行',
      ),
    tier: 'strict',
    params: [
      {
        key: 'extra',
        kind: 'list',
        label: () => t('另外算检查配置的文件'),
        hint: () => t('相对项目根的路径通配，一行一个，例如 scripts/file-caps.json；不带目录的按文件名匹配'),
        default: [],
      },
    ],
  },
  {
    id: 'loop-hint',
    event: 'tool.after',
    name: () => t('原地打转提醒'),
    description: () =>
      t(
        '同一条命令连续失败几次时，补一句让它换个思路或者说明卡在哪（要 CLI 报得出失败：Claude Code、Pi、Command Code）',
      ),
    tier: 'strict',
    params: [
      {
        key: 'times',
        kind: 'number',
        label: () => t('连续失败几次提醒'),
        hint: () => t('1 到 100，默认 3'),
        default: 3,
      },
    ],
  },
  {
    // A2（designs/Agent写代码能力-提升与扩展分析.md）：别家工具的参数名不再手写进提示词，传错时由面板补上真实的参数表
    id: 'arg-table-hint',
    event: 'tool.after',
    name: () => t('参数传错时补参数表'),
    description: () =>
      t(
        'MCP 工具报参数不对（未知参数、缺必填、取值不对）时，把这个工具真实的参数表（面板探测服务时存下的参数名、必填和取值）补给模型，让它照表改、不要换个值再试；同一个工具一个对话只补一次',
      ),
    tier: 'standard',
  },
  {
    id: 'big-output-hint',
    event: 'tool.after',
    name: () => t('大输出提醒'),
    description: () =>
      t(
        '一次命令输出、读文件的结果超过字数时补一句：下次先重定向到文件再搜，长命令放后台，大日志派子任务去读（结果已经进了上下文，这句只管下一次；每次调用最多提醒两次）',
      ),
    tier: 'standard',
    params: [
      {
        key: 'chars',
        kind: 'number',
        label: () => t('超过多少字提醒'),
        hint: () => t('默认 20000；0 表示不提醒'),
        default: 20000,
      },
    ],
  },
  {
    id: 'plan-pace',
    event: 'tool.after',
    name: () => t('计划没跟上提醒'),
    description: () =>
      t(
        '项目里的对话改文件、跑命令时，计划没有进行中的步骤，或者进行中的那一步动手多次还没更新，补一句让它先用 set_plan 标完成、标下一步（同一步提醒几次可以设置）',
      ),
    tier: 'standard',
    params: [
      {
        key: 'calls',
        kind: 'number',
        label: () => t('动手几次没更新就提醒'),
        hint: () => t('1 到 100，默认 20；超过 3 分钟没更新时，到三分之一就提醒'),
        default: 20,
      },
      {
        key: 'times',
        kind: 'number',
        label: () => t('同一步最多提醒几次'),
        hint: () => t('1 到 100，默认 1；提醒过后再动手到上面的次数才提醒下一次'),
        default: 1,
      },
    ],
  },
  {
    id: 'verify-before-end',
    event: 'turn.beforeEnd',
    name: () => t('改完没验证'),
    description: () =>
      t('这条消息以来改过文件，之后却一条命令都没跑就要结束时，拦一次让它跑一下检查（或说明为什么不用跑）'),
    tier: 'strict',
  },
  {
    // id 沿用以前的「改文件后推送教训」：用户按项目关过的开关照旧生效
    id: 'push-lessons',
    event: 'tool.before',
    name: () => t('推送项目教训和经验'),
    description: () =>
      t(
        '跑命令、改文件之前，把命令或文件对得上的项目教训补给模型；搜索之前把关键词对得上的项目经验（位置、叫法）直接给它；工具报错之后按报错内容找以前记下的解法；第一次读或改某个模块的文件时推这个模块的入口和模块文档，改文件要新增公开函数时提醒先搜有没有现成的。同一条在一个对话里只推一次，推了的在对话里那一行下面标出来',
      ),
    tier: 'minimal',
  },
  {
    // 风格技能正文只推一次，长对话后半段照样忘：改完由面板对着新增的行查几种机器认得出的写法（shared/code/style-checks.ts）
    id: 'code-style-check',
    event: 'tool.before',
    name: () => t('改代码时检查代码风格'),
    description: () =>
      t(
        '改代码文件之前，按代码风格技能查这次新增的行（Lua：self 成员没在 ---@field 里声明、函数注释超过两行、步骤编号和改动记录注释、注释过多、入口日志、Tick 里新建 table、续行、全局变量），查到了提醒模型改掉；各语言再看结构（往已有文件里一次加好几个函数、又加一个状态标记），提醒模型先想想新代码该放哪、状态要不要收成一个字段，由模型判断。同一条在一个对话里只提醒一次，只提醒不拦截',
      ),
    tier: 'minimal',
  },
  {
    id: 'situational-rules',
    event: 'tool.before',
    name: () => t('情境规则'),
    description: () =>
      t(
        '只在某个情境才用得上的细则（例如弱模型第一次改文件前还没列计划），不常驻在角色设定里，到那一刻才推给模型；每条在一个对话里只推一次，只提醒不拦截',
      ),
    tier: 'minimal',
  },
  {
    // 技能由面板推送（ADR 0083）：精简档也开，不看扶持档位——用户要的是不漏用技能；条件和每个技能的开关在「Agent 工具 → 技能」
    id: 'skill-push',
    event: 'tool.before',
    name: () => t('按情境推技能'),
    description: () =>
      t(
        '启动时只带角色自带的技能，其他技能在用得上的那一刻（要改 Lua 文件、跑测试失败、要收尾……）由面板把 SKILL.md 正文直接推给模型；同一个技能一个对话只推一次，上下文压缩后再推一次。每个技能的条件和开关在「Agent 工具 → 技能」里改',
      ),
    tier: 'minimal',
    params: [
      {
        key: 'tokens',
        kind: 'number',
        label: () => t('一个对话最多推多少 token 的正文'),
        hint: () => t('超过后只推一行路径；默认 20000，0 表示只推路径'),
        default: 20000,
        min: 0,
        max: 200000,
      },
    ],
  },
]

export const BUILTIN_HOOKS: BuiltinHook[] = DEFS.map((h) => ({ ...h, defaultOn: tierOn(DEFAULT_TIER, h) }))

type OnData = Pick<HooksData, 'builtins' | 'projects'> & Partial<Pick<HooksData, 'tier' | 'projectTiers'>>

/**
 * 开关，按这个顺序取：这个项目单独设的 → 这个项目选的档位 → 全局单独设的 → 全局档位。
 * 项目选了档位就是「这个项目按这一档」，全局逐个改过的不再带进来。
 * boost 是按这一轮模型档位加强扶持给的档位（shared/models/support.ts）：只在落到全局档位时和它取更严的，
 * 项目手动选的档位、逐个改过的开关都比它优先
 */
export function builtinOn(data: OnData, h: BuiltinHook, projectId = '', boost?: HookTier) {
  const mine = projectId ? data.projects[projectId]?.[h.id] : undefined
  if (mine !== undefined) return mine
  const pt = projectId ? data.projectTiers?.[projectId] : undefined
  if (pt) return tierOn(pt, h)
  const global = data.tier ?? DEFAULT_TIER
  const tier = boost && HOOK_TIERS.indexOf(boost) > HOOK_TIERS.indexOf(global) ? boost : global
  return data.builtins[h.id] ?? tierOn(tier, h)
}

/** 不看逐个改过的开关时，这一层按档位该是什么：项目层看项目档位，没选跟全局 */
export function tierDefault(data: OnData, h: BuiltinHook, projectId = '') {
  const pt = projectId ? data.projectTiers?.[projectId] : undefined
  if (pt) return tierOn(pt, h)
  return projectId ? builtinOn(data, h) : tierOn(data.tier ?? DEFAULT_TIER, h)
}

/** 这一层逐个改过、和档位不一样的内置钩子有几个（界面上写「标准（改过 2 个）」） */
export function tierChanged(data: OnData, projectId = '') {
  return BUILTIN_HOOKS.filter((h) => {
    const set = projectId ? data.projects[projectId]?.[h.id] : data.builtins[h.id]
    if (set === undefined) return false
    return set !== (projectId ? tierDefault(data, h, projectId) : tierOn(data.tier ?? DEFAULT_TIER, h))
  }).length
}

/** 参数：设置里改过的，没改过用默认值 */
export function builtinParam(data: Pick<HooksData, 'params'>, h: BuiltinHook, key: string): string[] | number {
  const def = h.params?.find((p) => p.key === key)
  const v = data.params[h.id]?.[key]
  if (!def) return []
  if (def.kind === 'number') return typeof v === 'number' ? v : (def.default as number)
  return Array.isArray(v) ? v : (def.default as string[])
}

export const builtinNumber = (data: Pick<HooksData, 'params'>, id: string, key: string): number => {
  const h = BUILTIN_HOOKS.find((x) => x.id === id)
  const v = h ? builtinParam(data, h, key) : 0
  return typeof v === 'number' ? v : 0
}

export const builtinList = (data: Pick<HooksData, 'params'>, id: string, key: string): string[] => {
  const h = BUILTIN_HOOKS.find((x) => x.id === id)
  const v = h ? builtinParam(data, h, key) : []
  return Array.isArray(v) ? v : []
}
