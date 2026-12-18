import type {
  Flow,
  FlowEdge,
  FlowNode,
  NodeHooks,
  NodeStep,
  ParamValues,
  WorkflowExpose,
  WorkflowInput,
} from '../schema.ts'
import { autoLayout } from '../flow/index.ts'
import { END, START } from '../schema.ts'
import { DOC_PLACE_SIBLING, DOC_PLACES } from '../doc-root.ts'

/**
 * 内置工作流：项目常驻的「通用项目」「UE 项目」，加上规范开发、迁移、架构、评审、依赖和发布准备；美术资产链（Blender）在插件仓库 fixcode-h/agent-plugins 的 Blender 插件里（ADR 0059）。
 * 启动时全部自动装一次（见 install.ts 的 seedProjectWorkflows），用户删掉的不再装回来。
 * 工作流只由父对话启动，是父对话名下的一次工作流运行（ADR 0053）；改代码的只做到「实现 + 快速检查 + 文档同步」，
 * 评审、完整测试和合回由那个子对话的执行角色收尾（见 CHILD_RULES）。when / notFor / kind 是父对话挑工作流看的。
 * 节点里的 agent 写内置 Agent 的 key（./agents.ts），装的时候换成本机的 Agent id。
 * 节点说明是交给 CLI 的提示词，不翻译。
 */
interface NodeStepSpec {
  id: string
  title: string
  agent: string
  tier?: FlowNode['tier']
  params?: ParamValues
  instructions: string
  /** 这一步完成后执行的验收流程（同一工作流里的流程 id） */
  review?: string
  maxRounds?: number
  /** 这一步完成后等用户确认 */
  confirm?: boolean
  retries?: number
}
interface NodeSpec {
  id: string
  title: string
  /** 单执行者节点用；有 steps 时不需要 */
  agent?: string
  tier?: FlowNode['tier']
  params?: ParamValues
  instructions: string
  /** 按顺序执行的步骤：上一步的输出作为下一步的输入 */
  steps?: NodeStepSpec[]
  /** 完成后执行的验收流程（同一工作流里的流程 id） */
  review?: string
  maxRounds?: number
  /** 完成后等用户确认 */
  confirm?: boolean
  retries?: number
  /** 只在这个节点里自带的授权（FlowNode.grants） */
  grants?: { rule: string; label?: string }[]
  /** 上游确认的报告里选了这项才跑（FlowNode.runIfPicked） */
  runIfPicked?: { from: string; label: string }
}
interface FlowSpec {
  id: string
  name: string
  description?: string
  nodes: NodeSpec[]
  /** [from, to, 条件]；start / end 是流程的开始和结束 */
  edges: [string, string, ('pass' | 'fail')?][]
}
export type { FlowSpec, NodeSpec, NodeStepSpec }
export interface BuiltinWorkflow {
  key: string
  name: string
  description: string
  /** 放进哪个工作流分类（按名字找，没有就建） */
  category: string
  /** 主 Agent（常驻编排器，也是处理追加要求的那一个） */
  main: string
  members: [string, string][]
  document: string
  /** 对外暴露给项目的配置项 */
  expose?: WorkflowExpose[]
  /**
   * 每个项目的父对话都能启动，不用在项目设置里加进可选工作流（原来给「方案设计」用，它 ADR 0095 下线后暂时没有工作流标它）
   */
  everyProject?: boolean
  /** 父对话挑工作流看的（ADR 0044）：什么时候用、什么时候不用、改不改代码。旧定义（legacy-*.ts）没有 */
  when?: string
  notFor?: string
  kind?: 'change' | 'readonly'
  /** 工作流自带的授权（WorkflowFields.grants） */
  grants?: { rule: string; label?: string }[]
  /** 改代码但直接在父对话目录里跑（WorkflowFields.inPlace） */
  inPlace?: boolean
  flows: FlowSpec[]
}

/** 「通用项目」的 key：项目没有指定工作流时用它 */
export const GENERAL_KEY = 'project-general'
export const GENERAL_ORIGIN = `builtin:${GENERAL_KEY}`
export const GENERAL_NAME = '通用项目'

/** 「UE 项目」的 key */
export const UE_PROJECT_KEY = 'project-ue'
export const UE_PROJECT_NAME = 'UE 项目'

/** 串起来：a → b → c */
export const chain = (...ids: string[]) => ids.slice(1).map((id, i) => [ids[i], id] as [string, string])

/** 项目结构技能的选择项：所有项目都用 project-structure，UE 项目再加 ue-project-structure（特化会自动带上通用的） */
const STRUCTURE: WorkflowExpose = {
  key: 'projectStructure',
  label: '项目结构技能',
  type: 'select',
  options: ['project-structure', 'ue-project-structure'],
  default: 'project-structure',
  target: 'skill',
  targetId: 'projectStructure',
  description: '统筹和执行用来了解这个项目的目录、构建、测试和运行方式',
}

/** 文档根：P4 项目在项目设置里下拉选（项目外层同级 ProjectDoc/docs 或项目内 docs），见 shared/doc-root.ts */
const DOC_ROOT: WorkflowExpose = {
  key: 'docRoot',
  label: '文档根',
  type: 'select',
  options: DOC_PLACES,
  default: DOC_PLACE_SIBLING,
  target: 'agent',
  targetId: 'docRoot',
  description: '只在 P4 项目里设置：项目外层同级 ProjectDoc/docs 各分支共用、不做 P4 操作，项目内 docs 随项目纳管',
}

/**
 * 改代码的工作流由父对话启动成一次工作流运行（ADR 0053）：流程图跑完后面板接一个固定的「收尾」节点
 * （执行角色补齐并提交，验收流程是评审 → 测试，不通过就修，见 shared/flow/run-wrap.ts），再由父对话合回。
 * 工作流里再放评审、完整验收或提交节点就会重复，还会把顺序弄反（完整测试跑在评审前面）。
 */
const CHILD_RULES = `- 这个工作流由父对话启动成一次工作流运行，只做到「实现 + 快速检查 + 文档同步」：流程图跑完后面板接着收尾（执行角色补齐并提交，再评审、跑完整测试，不通过就修），然后由父对话合回，工作流里不放评审、完整验收和提交节点。
- 实现节点改完只跑项目测试步骤里标「快速」的检查（类型检查、代码检查这类），记下命令和结果；完整测试和编译留到评审之后。
- 要落盘的文档交给「文档」角色写进文档根；Bug 记录只记用户报的 Bug，开发、自测、评审中自己发现的问题不写。
- 推送、PR、submit、合并到主干由父对话决定，子对话不执行、不询问、也不建议。
- 只改任务范围内的文件，不覆盖、不认领用户已有的改动。`

/** 文档同步节点：放在改代码的工作流最后，评审之前做完 */
/**
 * 理解需求的节点把用户原话拆成需求对照（2026-11-26 复盘 §5-1，shared/run/needs.ts）：之后每个节点的提示词里都带着它，
 * 做完逐条标落地、延期或不做，界面上看得出哪条没落地
 */
const NEEDS_SPLIT =
  '\n- 动手出方案之前，用 write_state 的 needs 把用户原话拆成需求对照：每条一句、用用户的说法（只写 text），不加你推断的需求；方案确认后照样以这几条为准。'

const DOCS_NODE: NodeSpec = {
  id: 'docs',
  title: '文档同步',
  agent: 'docsync',
  tier: 'low',
  instructions:
    '把这次改动同步进模块文档：职责、入口、数据流或已知问题变了才改，改到的模块还没有文档时补上；没有要更新的写明原因。这次修的是用户报的 Bug 才写 Bug 记录。',
}

/** 「通用项目」：任何类型的项目都能用的常驻流程，也是父对话起正式功能开发时默认用的工作流 */
export const GENERAL: BuiltinWorkflow = {
  key: GENERAL_KEY,
  name: GENERAL_NAME,
  description: '项目默认的工作流：识别现场并确认方案 → 实现并跑快速检查 → 同步文档；评审、完整测试和合回由子对话收尾',
  category: '项目',
  when: '正式的功能开发：跨模块、要先确认方案再动手',
  notFor: '小改动、Bug、问答',
  kind: 'change',
  main: 'orchestrator',
  members: [
    ['orchestrator', '项目对话的统筹：把用户需求分给合适的子对话'],
    ['worker', '子对话的执行者：在对话里直接做；工作流运行的收尾也由它做（补齐提交，按评审和测试意见修）'],
    ['analyst', '识别现场，收敛需求，出方案等你确认'],
    ['developer', '按确认的方案实现'],
    ['docsync', '同步项目文档'],
    ['worklog', '把指定日期各项目做完的事汇总成一份简短的 Markdown 报告'],
  ],
  document: `## 适用
正式的功能开发：跨模块、要先确认方案再动手。小改动、Bug 和问答不走工作流；需要完整规范链路的大功能用「功能开发（OpenSpec）」。

## 约定
- 版本控制和文档根在第一个节点识别，后面的节点按它的结论操作。
- 方案确认之前不写代码；确认之后中途不再逐步确认，遇到不可逆操作、需求矛盾、和方案冲突时才停下。
${CHILD_RULES}`,
  expose: [STRUCTURE, DOC_ROOT],
  flows: [
    {
      id: 'main',
      name: '主流程',
      nodes: [
        {
          id: 'design',
          title: '识别现场与方案',
          agent: 'analyst',
          tier: 'high',
          params: { scene: true, scale: 'bounded' },
          confirm: true,
          instructions:
            '先识别现场（版本控制、文档根、已有改动），读 MODULE-MAP 和相关模块文档定位到模块和代码；再用一两句复述这次要做什么，给出简短方案：做法、要改的文件、验证方式、验收标准。不清楚的地方问用户，确认后再进入实现。' +
            NEEDS_SPLIT,
        },
        {
          id: 'impl',
          title: '实现',
          agent: 'developer',
          tier: 'high',
          params: { lang: '多种' },
          retries: 1,
          instructions:
            '按已确认的方案实现，改完跑项目测试步骤里标「快速」的检查并记下命令和结果；完整测试和编译留到评审之后。改动分成几块互不依赖、不改同一个文件时，用 spawn_agents 派子任务并行做，自己负责拆分、取回结果后统一检查。',
        },
        DOCS_NODE,
      ],
      edges: chain(START, 'design', 'impl', 'docs', END),
    },
  ],
}

/** 「UE 项目」：在「通用项目」的基础上换成 UE 的结构技能，编译交给父对话 */
const UE_PROJECT: BuiltinWorkflow = {
  key: UE_PROJECT_KEY,
  name: UE_PROJECT_NAME,
  description: 'UE 项目的工作流：识别与侦察 → 确认方案 → C++ / Lua 实现 → 同步文档；编译由父对话按申请统一做',
  category: '项目',
  when: 'UE 项目里的正式功能开发：跨模块、要先确认方案再动手',
  notFor: '小改动、Bug、问答',
  kind: 'change',
  main: 'orchestrator',
  members: [
    ['orchestrator', '项目对话的统筹：按 UE 的结构和资产规则分派，收到申请时占位编译'],
    ['worker', '子对话的执行者：改代码、做不需要编译的检查，向父对话申请编译'],
    ['explorer', '调研：只读侦察架构、构建、资产和影响面'],
    ['analyst', '出方案等你确认'],
    ['developer', 'C++ / Lua 实现'],
    ['docsync', '同步项目文档'],
  ],
  document: `## 适用
Unreal Engine 项目的 C++ / Lua / 资源改动，Git、P4 或没有版本控制的项目都能用。

## 约定
- 目录、模块、Build.cs / Target.cs、UHT/UBT、资产和 Cook 的规则按 project-structure 和它的 UE 特化 ue-project-structure。
- 版本控制在「识别现场与侦察」自动识别，后面的节点按识别结果操作：Git 只处理本次任务的文件；P4 改文件时面板会先替你签出（写不进去时才自己 p4 edit / add），最后按 [C++]、[XLSX]、[Lua]、[Other] 分 pending。
- 验证到编译为止：不跑引擎的 Automation RunTests / Gauntlet（面板会拦）。能在游戏里操作到的新功能，合回并编译通过后由父对话接着起在游戏里测试的工作流（装了 UE 插件才有，看可选工作流的「适用」），在游戏里定测试点、写 GameTest 脚本、跑、修、通过的进回归；这个工作流里不写测试脚本。
- 编译归父对话：子对话和工作流节点都不编译、不 Cook、不启动 Editor，只做不需要编译的检查（Lua 语法、静态检查、对照调用方自查）；评审之后由执行角色向父对话申请编译（独立分支里是 submit_merge 带 build，共用目录是 request_build），编译报错交回来再修。需要 Editor、PIE 或设备的验证登记为延期验证。
${CHILD_RULES}`,
  expose: [{ ...STRUCTURE, default: 'ue-project-structure' }, DOC_ROOT],
  flows: [
    {
      id: 'main',
      name: '主流程',
      nodes: [
        {
          id: 'scout',
          title: '识别现场与侦察',
          agent: 'explorer',
          tier: 'medium',
          params: { scene: true, focus: '综合', stack: 'ue', target: '影响面' },
          instructions:
            '先识别现场（Git 的分支和未提交改动，P4 的 client、stream 和限定路径的 opened，或者没有版本控制）和文档根，结果里写明是哪种版本控制；再围绕这次需求侦察模块、构建和影响面，包括 C++ 与 Lua 的调用边界。',
        },
        {
          id: 'design',
          title: '确认方案',
          agent: 'analyst',
          tier: 'high',
          params: { scale: 'bounded' },
          confirm: true,
          instructions:
            '结合侦察结果给出方案：改动的模块和文件、C++ / Lua 分工、导出和反射边界、验证方式。等用户确认。' +
            NEEDS_SPLIT,
        },
        {
          id: 'impl',
          title: '实现',
          agent: 'developer',
          tier: 'high',
          params: { lang: '多种', tdd: false },
          retries: 1,
          instructions:
            '按已确认的方案实现。C++ 和 Lua 两边互不依赖时可以用 spawn_agents 派子任务并行改，导出和反射边界由你统一核对。P4 项目改文件时面板会先替你签出，写不进去时才自己 p4 edit / add。不要编译（子任务也不要），有 Lua 改动时做语法检查，记下做了哪些检查；编译由执行角色在评审之后向父对话申请。不写 GameTest 测试脚本：在游戏里测试由合回、编译通过后父对话起的测试工作流做，这里在结果里写明这次改动在游戏里能怎么验证（入口界面、操作、该看到什么），交给它当测试点。不跑引擎的 Automation RunTests。',
        },
        {
          ...DOCS_NODE,
          instructions:
            '把这次改动同步到识别出的文档根里的模块文档；没有要更新的写明原因。这次修的是用户报的 Bug 才写 Bug 记录。',
        },
      ],
      edges: chain(START, 'scout', 'design', 'impl', 'docs', END),
    },
  ],
}

export const BUILTIN_WORKFLOWS: BuiltinWorkflow[] = [
  GENERAL,
  UE_PROJECT,
  {
    key: 'openspec',
    name: '功能开发（OpenSpec）',
    description:
      '复杂功能的完整链路：识别与前置检查 → 设计压测 → 规范门禁 → 按 tasks 实现（同时同步文档）→ 延期验证项 → 执行立即验证 → 归档（没过请你决定）',
    category: '开发',
    when: '用户要求按规范走，或者项目用 OpenSpec 管需求',
    notFor: '没有规范要求的日常功能',
    kind: 'change',
    main: 'developer',
    members: [
      ['spec', '识别现场与前置检查、写规范、规范门禁、归档'],
      ['analyst', '收敛需求并压测设计'],
      ['developer', '按 tasks 实现'],
      ['tester', '整理延期验证项请你决定，执行你选了立即验证的项'],
      ['docsync', '同步项目文档'],
    ],
    document: `## 适用
需要完整规范的复杂功能（OpenSpec）。阶段顺序由这个工作流保证，openspec 技能只负责各阶段的产物和门禁。

## 关键门禁
- 前置检查不通过就停下，先把 OpenSpec 环境准备好。
- 设计共识和承载方式（新建规范 / 增补已有规范）一次确认。
- 规范要过门禁：openspec validate 没有 ERROR（字数这类 WARNING 不算）、每条需求都有 task 覆盖验证、design 没有「待定」。
- tasks 每条验证通过才勾选，证据写进 acceptance；验证只能延期的勾成「- [x] …（延期 Dn）」；设计假设被证伪时停下回到设计。
- 新代码依赖这次没生成的东西（要导表的枚举、表、生成代码）时，生成、判空兜底或按阻断交回，不留给别人的环境。
- 做不了的验证列成延期验证项，由用户决定立即验证还是暂缓；选了立即验证的由「执行立即验证」去做（UE 项目里自带游戏内测试和执行 Lua 的授权）。
- 归档前：没有未勾选项，每个勾选都有证据或有用户定过的延期项；没过时请你决定补齐、接受风险还是先不归档。

## 约定
${CHILD_RULES}`,
    flows: [
      {
        id: 'main',
        name: '主流程',
        nodes: [
          {
            id: 'pre',
            title: '识别现场与前置检查',
            agent: 'spec',
            tier: 'low',
            params: { scene: true, stage: '前置检查' },
            instructions: '先识别现场，读文档定位和这次需求相关的模块；再检查 OpenSpec 环境是否就绪。',
          },
          {
            id: 'design',
            title: '设计与压测',
            agent: 'analyst',
            tier: 'high',
            params: { scale: 'architectural', grill: true },
            confirm: true,
            instructions:
              '收敛需求，写一次性的设计摘要（目标、非目标、路线、验收初稿），再用 grilling 压测。最后请用户一次确认两件事：设计共识，以及承载方式（新建规范 / 增补已有的强关联规范）。' +
              NEEDS_SPLIT,
          },
          {
            id: 'propose',
            title: '写规范',
            agent: 'spec',
            tier: 'high',
            params: { stage: '落规范' },
            review: 'gate',
            maxRounds: 3,
            instructions: '按确认的设计和承载方式创建变更，写全 proposal、specs、design、tasks 和 acceptance 骨架。',
          },
          {
            id: 'impl',
            title: '按 tasks 实现',
            agent: 'developer',
            tier: 'high',
            params: { records: false },
            retries: 1,
            // 加载冒烟要起 PIE、热重载 Lua（复盘 2026-11-26 P1-12：没授权时卡在等授权卡），和「执行立即验证」一样自带
            grants: [
              { rule: 'plugin:ue:self-test', label: '自己跑游戏内测试（PIE、GameTest、GM）' },
              { rule: 'plugin:ue:lua-exec', label: '在 UE 里执行 Lua 代码' },
            ],
            instructions:
              '按 openspec 技能的 stage-3.md 做（只读这一份和 SKILL.md）。先按 specs 和 tasks 看清这次波及的模块、入口和契约；再按 tasks.md 依次实现：每条先查相关历史 Bug，改完跑这条的验证和项目的快速检查，通过才勾选并把证据写进 acceptance；验证只能延期的登记延期项，勾成「- [x] …（延期 Dn）」。\n' +
              '- tasks 有 3 组以上、组间不改同一批文件时，每组用 spawn_agents 派一个子任务，你只核对结果、统一勾选和写证据，不要一个会话从头做到尾。\n' +
              '- 新代码在运行时依赖这次还没生成的东西（要导表的枚举和表、生成的代码、蓝图），或改了全局共用的入口：能生成就生成，生成不了就判空兜底，两样都做不到就按阻断交回，不要登记成延期验证（stage-3.md「运行期依赖」）。\n' +
              '- 在项目目录里直接改、改动不用编译就生效、运行中的 UE 编辑器连得上时，tasks 做完做一次加载冒烟（stage-3.md 最后一节）：先 ue_editor action=pie_start 带 map，PIE 起来后再 ue_lua action=reload；离线测试的桩不能代替它。\n' +
              '- UE 项目里装了 GameTest 时，acceptance 里标了 GameTest 的 Scenario 按 openspec 技能 panel/gametest.md 写成脚本、validate 过，能跑就在冒烟的 PIE 里跑，跑不了的登记延期项。\n' +
              '发现设计假设不成立时停下，写明哪条假设、证据和受影响的 tasks。',
          },
          {
            ...DOCS_NODE,
            instructions:
              '把这次变更涉及的模块文档同步好（主 specs 由归档同步，不用再抄一遍）；没有要更新的写明原因。这次修的是用户报的 Bug 才写 Bug 记录。这一步和延期验证、归档同时进行，只写模块文档，不碰 openspec/changes 下的文件。\n' +
              '- 文档和 ADR 里不要链到 openspec/changes/<变更名>/ 下的文件：归档会把整个目录移走，链接就断了；要引用就链主 specs（openspec/specs/<能力>/spec.md），写变更名即可。\n' +
              '- 先看这次已经改过哪些模块文档（实现和子任务常会顺手改 README），只补缺的，不重写一遍。',
          },
          {
            id: 'deferred',
            title: '延期验证项',
            agent: 'tester',
            tier: 'medium',
            params: { scope: '本次改动', regress: false },
            confirm: true,
            instructions:
              '不重跑整套测试（评审后由执行角色统一跑），这一步只列清单、不做验证：把实现中登记的延期验证项列出来（读 acceptance.md，按 openspec 技能 stage-4.md 第 3 步），用 submit_report 交阶段报告，每项一个决策（D1、D2…），选项「立即验证」「暂缓（待用户完成）」，details 写每项怎么验证、需要什么环境（GameTest 脚本的项写脚本路径）。你自己能做的（命令、连得上的运行中程序）推荐立即验证，只能用户做的推荐暂缓。\n' +
              '- UE 项目里有能在游戏里操作到的改动时，多列一项「游戏内验证」，写上测试点和该在哪张地图测。\n' +
              '- 用户选了立即验证的由下一步「执行立即验证」去做，这里不做。',
          },
          {
            id: 'verify',
            title: '执行立即验证',
            agent: 'tester',
            tier: 'medium',
            params: { scope: '本次改动', regress: false },
            // 用户一项都没选立即验证时不起 Agent（复盘 2026-11-26 P2-3）
            runIfPicked: { from: 'deferred', label: '立即验证' },
            // 用户在上一步选了「立即验证」就是同意在游戏里测（复盘 2026-11-25 C1：归档节点 8 分钟弹了 19 张授权卡）。
            // 规则键是 UE 插件的，其他项目碰不到这两类操作，不起作用
            grants: [
              { rule: 'plugin:ue:self-test', label: '自己跑游戏内测试（PIE、GameTest、GM）' },
              { rule: 'plugin:ue:lua-exec', label: '在 UE 里执行 Lua 代码' },
            ],
            instructions:
              '只做上一步用户选了「立即验证」的项（看「输入」里用户确认的决策）；一项都没有就直接写「没有要立即验证的」结束。\n' +
              '- 逐项按清单里的步骤验证，结果写回 acceptance.md 对应的 Dn：通过记 passed 和证据；没通过记失败、实际现象和日志行，不要改代码修（修是实现的事，写清楚交给归档和父对话决定）。\n' +
              '- 游戏内验证：在项目目录里跑（不是独立分支）、UE 编辑器连得上时就在这里做：ue_editor action=pie_start map=<要测的地图>（等 PIE 起来才返回，不用 sleep，编辑器里的图不动），有 GameTest 脚本的项直接 ue_gametest action=run scenario=<路径> 跑（openspec 技能 panel/gametest.md），其余用 ue_lua、ue_get / ue_call 检查，ue_log 只看这次 PIE 之后的错误，做完 pie_stop。这一步自带游戏内测试和执行 Lua 的授权，不会弹卡。在独立分支里（编辑器看不到这些改动）或编辑器没开、要编译 C++ 时不硬来：在结果里写明请父对话合回、编译通过后起「父对话能起的工作流」里在游戏里测试的那个，并写上测试点。\n' +
              '- PIE 里出过错（脚本报错、模块取不到）先 pie_stop 再重开，不要在坏掉的会话上接着查。',
          },
          {
            id: 'archive',
            title: '归档',
            agent: 'spec',
            tier: 'medium',
            params: { stage: '归档' },
            instructions:
              '检查归档门禁，过了就归档；没过交不通过，blockers 写清缺口。需求对照里还有没落地、也没标延期或不做的条目，同样算没过。',
          },
          {
            id: 'blocked',
            title: '归档受阻，请你决定',
            agent: 'spec',
            tier: 'low',
            params: { stage: '归档受阻' },
            confirm: true,
            instructions: '把上一步列出的缺口整理成阶段报告，请用户决定怎么处理。',
          },
          {
            id: 'settle',
            title: '按决定归档',
            agent: 'spec',
            tier: 'medium',
            params: { stage: '按决定归档' },
            instructions: '按上一步用户的决定补齐、归档，或者记下停在哪。',
          },
        ],
        // 文档同步不等归档：和延期验证、归档并行（复盘 B3、B5：延期节点等用户 62 分钟时文档一直没动；归档没过时运行停住，文档也没同步）
        edges: [
          ['start', 'pre'],
          ['pre', 'design', 'pass'],
          ...chain('design', 'propose', 'impl', 'deferred', 'verify', 'archive'),
          ['impl', 'docs'],
          ['docs', END],
          ['archive', END, 'pass'],
          ['archive', 'blocked', 'fail'],
          ...chain('blocked', 'settle', END),
        ],
      },
      {
        id: 'gate',
        name: '规范门禁',
        description: '检查规范是否能进入实现',
        nodes: [
          {
            id: 'gate',
            title: '规范门禁',
            agent: 'spec',
            tier: 'medium',
            params: { stage: '规范门禁' },
            instructions: '检查上面「输入」里的规范。',
          },
        ],
        edges: chain(START, 'gate', END),
      },
    ],
  },
]

/**
 * 整理时合并掉的内置工作流 → 接替它的工作流。启动时本机没改过的副本删掉，项目里的引用改指到接替的那个；
 * 用户改过的副本保留不动（见 install.ts 的 retireBuiltinWorkflows）。
 * - 日常开发：和「通用项目」的主流程是同一件事。
 * - UE 功能开发：和「UE 项目」的主流程是同一件事。
 * - 项目初始化：项目设置里的「AI 初始化项目」已经覆盖（写 AGENTS.md 和文档框架、推荐测试步骤和工作流）。
 * - Bug 修复（ADR 0044 下线）：Bug 交子对话在对话里按逐层定位做，固定节点会丢掉中间的线索。
 * - 方案设计（ADR 0095 下线）：改成方案子对话，阶段和确认由 shared/design-child/ 管。
 * - 数据与配置迁移、代码评审、依赖升级与安全、发布与回滚（用户 2026-12-10 定下线）：协调器只在点名时起工作流（ADR 0094），
 *   这几个一直没人点；评审由执行角色收尾前派「评审」，其余按普通子对话做。
 */
export const RETIRED_WORKFLOWS: Record<string, string> = {
  'daily-dev': GENERAL_KEY,
  'ue-dev': UE_PROJECT_KEY,
  bootstrap: GENERAL_KEY,
  // ADR 0044：Bug 不走固定剧本（下一步查哪里要看上一步查到了什么），交子对话按逐层定位做
  bugfix: GENERAL_KEY,
  // ADR 0095：出方案改开方案子对话（kind: "design"），「方案设计」工作流从内置里下掉（用户 2026-12-03）
  architecture: GENERAL_KEY,
  // 用户 2026-12-10 定：协调器不再自己起之后一直没人点名用的四个
  migration: GENERAL_KEY,
  review: GENERAL_KEY,
  deps: GENERAL_KEY,
  release: GENERAL_KEY,
}

/** 内置工作流里用到的所有 Agent（key） */
export function builtinAgentKeys(w: BuiltinWorkflow) {
  const keys = new Set([w.main, ...w.members.map((m) => m[0])])
  for (const f of w.flows)
    for (const n of f.nodes) {
      if (n.agent) keys.add(n.agent)
      for (const s of n.steps ?? []) keys.add(s.agent)
    }
  return [...keys]
}

/** 换成本机的 Agent id，生成可以直接保存的工作流（分类、标签由调用方填） */
export function buildWorkflow(
  w: BuiltinWorkflow,
  agentId: (key: string) => string,
): Omit<WorkflowInput, 'categoryId' | 'tags'> {
  return {
    name: w.name,
    description: w.description,
    mainAgentId: agentId(w.main),
    // 子 Agent 在节点上选，不再单独列团队；members 只用来决定要建哪些 Agent
    members: [],
    entryFlowId: 'main',
    document: w.document,
    expose: w.expose ?? [],
    when: w.when,
    notFor: w.notFor,
    kind: w.kind,
    ...(w.grants?.length && { grants: w.grants.map((g) => ({ rule: g.rule, label: g.label ?? '' })) }),
    ...(w.inPlace && { inPlace: true }),
    flows: w.flows.map((f) => buildFlow(f, agentId)),
  }
}

/**
 * 一个流程定义换成本机的 Agent id：升级旧副本时比较语义也要用同一套转换，
 * 保证「旧定义」和「本机副本」在同样的字段上比较。
 */
export function buildFlow(f: FlowSpec, agentId: (key: string) => string): Flow {
  return autoLayout({
    id: f.id,
    name: f.name,
    description: f.description ?? '',
    startPos: { x: 0, y: 0 },
    endPos: { x: 600, y: 0 },
    nodes: f.nodes.map((n): FlowNode => {
      const steps = (n.steps ?? []).map((s, i): NodeStep => ({
        id: s.id || `st${i + 1}`,
        title: s.title,
        kind: 'agent',
        agentId: agentId(s.agent),
        flow: null,
        tier: s.tier ?? '',
        params: s.params ?? {},
        instructions: s.instructions,
        retries: s.retries ?? 0,
        ...(s.confirm && { confirm: true }),
        review: s.review ? { kind: 'sub', id: s.review } : null,
        maxRounds: s.maxRounds ?? 3,
      }))
      return {
        id: n.id,
        title: n.title,
        kind: 'agent',
        agentId: steps.length ? '' : agentId(n.agent ?? ''),
        flow: null,
        tier: n.tier ?? '',
        params: n.params ?? {},
        steps,
        retries: steps.length ? 0 : (n.retries ?? 0),
        instructions: steps.length ? '' : n.instructions,
        x: 0,
        y: 0,
        hooks: {
          start: null,
          review: steps.length || !n.review ? null : { kind: 'sub', id: n.review },
          end: null,
          maxRounds: n.maxRounds ?? 3,
          ...(!steps.length && n.confirm && { confirm: true }),
        } satisfies NodeHooks,
        ...(n.grants?.length && { grants: n.grants.map((g) => ({ rule: g.rule, label: g.label ?? '' })) }),
        ...(n.runIfPicked && { runIfPicked: n.runIfPicked }),
      }
    }),
    edges: f.edges.map(([from, to, when], i): FlowEdge => ({ id: `e${i + 1}`, from, to, ...(when && { when }) })),
  })
}
