/**
 * 面板工具 submit_diagnosis（ADR 0045）：父对话派来的 Bug，子对话查到根因、修之前交诊断报告，用户确认了方案再改。
 * 定义、用法说明和调用都在这里（面板工具注册表的条目）；校验、记录、等确认的逻辑在 shared/bug/diagnosis.ts
 */
import type { Orchestra } from '../../shared/engine/host.ts'
import type { PanelTool } from './types.ts'

const text = (desc: string) => ({ type: 'string', description: desc })
const GRADE = { type: 'string', enum: ['good', 'cost', 'bad'] }

/** 档案的结构化字段（ADR 0046）：说明只写在 update_bug_case 里；request_logs 用其中的 collect */
const CASE_PROPS = {
  level: {
    type: 'string',
    enum: ['quick', 'standard', 'deep'],
    description: '级别：quick 快速 / standard 标准 / deep 深入',
  },
  levelNote: text('升降级的理由（降级必须写）'),
  stack: {
    type: 'array',
    description:
      '调用栈树（报告里画成树，最多 40 跳）：一跳一项，parent 写上一跳的 id 连成树，数组顺序就是执行顺序。entry 入口一个；从入口到出错点每一跳都写；fault 出错点一个（根因、方案必须有）；出错点之后本该执行却没执行的写 missed，一直写到现象出现的地方 symptom；和问题无关的旁支写 side。跨异步、事件、进程、第三方库的那一跳写 edge 和 edgeNote',
    items: {
      type: 'object',
      properties: {
        id: text('编号：S1、S2…（证据链、方案、日志计划按它引用）'),
        parent: text('上一跳的 id；入口不写'),
        file: text('文件（相对项目根）'),
        line: { type: 'number', description: '这一跳所在的行（面板会核对）' },
        fn: text('函数名；出错点可以写出错的那一句代码'),
        note: text('这一跳做了什么'),
        role: {
          type: 'string',
          enum: ['entry', 'path', 'fault', 'missed', 'symptom', 'side'],
          description: 'entry 入口、path 路过、fault 出错点、missed 该执行却没执行、symptom 现象出现处、side 无关旁支',
        },
        edge: {
          type: 'string',
          enum: ['call', 'async', 'event', 'ipc', 'lib'],
          description:
            '从上一跳过来跨了什么：call 普通调用、async 异步回调、event 事件派发、ipc 跨进程或网络、lib 第三方库内部',
        },
        edgeNote: text('边界说明，例如「事件 cart:change」「stream.end → finish」'),
        cond: {
          type: 'object',
          description: '这一跳的分支（出错点必写）：条件原文和实际走了哪边',
          properties: { text: text('条件原文，例如 left === 0'), took: text('实际走了哪边，例如 真 / else') },
          required: ['text', 'took'],
        },
        values: {
          type: 'array',
          description: '关键值：实际值和期望值，实际值要来自日志或命令输出（refs 写上 L / Q 编号）',
          items: {
            type: 'object',
            properties: { name: text('变量或表达式'), actual: text('实际值'), expected: text('期望值') },
            required: ['name', 'actual'],
          },
        },
        refs: {
          type: 'array',
          items: { type: 'string' },
          description: '挂在这一跳上的编号：L 日志点、H 假设、C 关键代码、Q 原文',
        },
      },
      required: ['id', 'file', 'fn'],
    },
  },
  stackFrom: {
    type: 'object',
    description:
      '调用栈从哪来：read 读代码推出、trace 来自报错堆栈（先把堆栈作为原文 Q 引用，trace 写它的编号；树上每一跳要是堆栈里的一帧，面板逐帧核对）、debugger 调试器',
    properties: { kind: { type: 'string', enum: ['read', 'trace', 'debugger'] }, trace: text('报错堆栈原文的编号 Q2') },
    required: ['kind'],
  },
  views: {
    type: 'object',
    description: '功能结构的时序图、类图、架构页：见方法「功能结构选哪种图」',
  },
  timeline: {
    type: 'array',
    description: '时间线：现象时间线（event 事件、state 状态流转）+ 变更时间线（change：提交、依赖、配置、数据、环境）',
    items: {
      type: 'object',
      properties: {
        at: text('时间（日志时间戳、提交时间）'),
        source: text('来源：path:line、进程、提交号'),
        kind: { type: 'string', enum: ['event', 'state', 'change'] },
        text: text('发生了什么、关键值'),
        abnormal: {
          type: 'boolean',
          description: '第一个异常事件、引入问题的那次变更',
        },
      },
      required: ['kind', 'text'],
    },
  },
  attribution: {
    type: 'object',
    description: '版本归因：是哪次改动引入的、是谁那边的问题',
    properties: {
      category: {
        type: 'string',
        enum: ['current', 'recent', 'legacy', 'external', 'environment', 'data', 'user', 'unknown'],
        description:
          '责任类别：current 本次改动、recent 近期变更、legacy 历史遗留、external 外部依赖、environment 环境配置、data 数据、user 用户操作、unknown 未确定',
      },
      change: text('提交号 / CL / rev'),
      author: text('提交人（照版本记录原文；Git 仓库里面板会按提交号再取一次核对）'),
      date: text('日期'),
      title: text('那次改动的标题'),
      how: {
        type: 'string',
        enum: ['blame', 'bisect', 'diff', 'log', 'none'],
        description: '怎么确定的',
      },
      confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
      note: text('依据；unknown 时写试过什么、还缺什么'),
    },
    required: ['category', 'how'],
  },
  noFix: {
    type: 'object',
    description:
      '查下来不用改代码时写（只在 phase: cause 用）：问题出在配置、数据、本来就这么设计、用法不对或外部依赖。用户同意后不再交修复方案，按 how 告诉用户怎么处理就收尾。之前写过、后来发现要改代码时传 {} 去掉',
    properties: {
      kind: {
        type: 'string',
        enum: ['config', 'data', 'design', 'usage', 'external'],
        description: 'config 改配置、data 处理数据、design 本来就是这么设计的、usage 用法不对、external 外部依赖的问题',
      },
      how: text('补充说明：为什么这样处理就好了（步骤写在 steps）'),
      steps: {
        type: 'array',
        items: { type: 'string' },
        description:
          '用户要做的操作，一步一项、按顺序（最多 8 步）：改哪项配置、怎么处理数据、正确的用法；最后一步写怎样算处理好（例如「用新包在移动端换色，颜色能变就好了」），做完还不行时怎么办也单独写一步',
      },
    },
  },
  rating: {
    type: 'object',
    description:
      '根因评级（根因证实后必填，报告最上面醒目显示）：tier 是这个错在哪个层次，percent 是你对根因的把握（0–100 的整数）',
    properties: {
      tier: {
        type: 'string',
        enum: ['low', 'mid', 'high'],
        description:
          'low 低级：粗心疏漏（写错名字、漏判空、漏改一处、复制粘贴没改全）；mid 中级：逻辑和边界（条件、顺序、状态没想全）；high 高级：设计、并发时序、跨模块契约',
      },
      percent: {
        type: 'integer',
        minimum: 0,
        maximum: 100,
        description:
          '把握：证据链三环都有原文、复现用例改前失败的写 90 以上；有一环靠推断的 60–85；还有解释不了的现象不超过 60',
      },
      why: text('一句话：为什么是这个等级、把握为什么是这个数（缺哪条证据）'),
    },
    required: ['tier', 'percent'],
  },
  consistency: {
    type: 'array',
    description: '根因怎么解释现象卡的每一条（为什么偶发、为什么只在这个环境、为什么以前没出）',
    items: {
      type: 'object',
      properties: { observation: text('现象'), explanation: text('怎么解释') },
      required: ['observation', 'explanation'],
    },
  },
  hypotheses: {
    type: 'array',
    description: '假设表：论证时列全候选假设（沿调用栈每个能让结果走偏的分叉），不只眼前这一层',
    items: {
      type: 'object',
      properties: {
        id: text('编号，例如 H1；日志计划的 hypothesis 按它对上'),
        text: text('假设'),
        status: { type: 'string', enum: ['confirmed', 'excluded', 'open'] },
        basis: text('依据'),
        hop: text('检验的是调用栈的哪一跳（S2）'),
      },
      required: ['text', 'status'],
    },
  },
  impact: {
    type: 'array',
    description: '影响面：要改的地方会碰到什么',
    items: {
      type: 'object',
      properties: {
        area: text('哪一块'),
        effect: text('怎么受影响'),
        verify: text('怎么验证'),
      },
      required: ['area', 'verify'],
    },
  },
  options: {
    type: 'array',
    description: '候选修法（标准、深入级别至少两个有实质区别的）',
    items: {
      type: 'object',
      properties: {
        id: text('编号，例如 A、B'),
        title: text('一句话'),
        change: text('改法'),
        files: { type: 'array', items: { type: 'string' } },
        covers: text('修得全：修掉了哪些现象和同类现场'),
        misses: text('漏了哪些'),
        surface: text('修改面'),
        risk: text('风险：可能引入的新问题和怎么防'),
        fit: text('契合：合不合现有架构和约定'),
        verifiable: text('可验证：怎么证明修好了'),
        grades: {
          type: 'object',
          description: '上面六项各自的判定：good 好、cost 有代价、bad 不满足',
          properties: {
            covers: GRADE,
            misses: GRADE,
            surface: GRADE,
            risk: GRADE,
            fit: GRADE,
            verifiable: GRADE,
          },
        },
        touches: {
          type: 'array',
          items: { type: 'string', enum: ['data', 'api', 'config'] },
          description: '会动到的契约：data 数据格式、api 接口、config 配置项（报告最上面会提醒用户）',
        },
        hops: {
          type: 'array',
          items: { type: 'string' },
          description: '改在调用栈的哪几跳（S3）',
        },
      },
      required: ['id', 'title', 'change'],
    },
  },
  chosen: {
    type: 'object',
    description: '选定的方案',
    properties: {
      id: text('options 里的编号'),
      why: text('为什么选它'),
      whyNotOthers: text('为什么不选别的；只有一个方案时写为什么没有别的'),
    },
    required: ['id', 'why'],
  },
  chain: {
    type: 'array',
    description:
      '因果链：按发生顺序一步一项，3–6 步。trigger 触发（什么操作、什么条件）→ 需要时加 link 中间环节（数据缺了什么、返回值怎么往上传）→ fault 出错点（哪段代码在什么条件下做错了什么）→ 需要时再加 link（连锁反应）→ symptom 现象（用户看到什么）。报告卡片上画成分步链条，所以 text 每步只写一件事、一句话（30 字左右），资源名、文件名放 sub；每步 proof 写证据（日志原文、测试输出、path:line）',
    items: {
      type: 'object',
      properties: {
        step: { type: 'string', enum: ['trigger', 'link', 'fault', 'symptom'] },
        label: text(
          '卡片上这一步的短名，6 个字以内（数据缺口、连锁）；不写按 step 显示（触发 / 中间 / 出错点 / 现象）',
        ),
        text: text('这一步：一句话，只写一件事'),
        sub: text('这一步涉及的资源名、文件名、槽位名（卡片上放在下面一行小字）'),
        proof: text('证据的一句说明（原文不要抄在这里，写进 quotes / codeRefs，用 refs 引用编号）'),
        refs: {
          type: 'array',
          items: { type: 'string' },
          description: '这一环引用的原文编号：quotes 的 Q1、codeRefs 的 C1。出错点引用一段代码加一条日志或命令输出',
        },
      },
      required: ['step', 'text', 'proof'],
    },
  },
  codeRefs: {
    type: 'array',
    description:
      '关键代码（优先写这个，代替 codeRef）：一段一项，出错点、触发条件、调用方分开写。只写位置和标记，代码原文由面板交报告时读出来存档；marks.text 面板逐字核对：行号偏了、空白不一样的面板自己改正，那几个字文件里没有的拒收',
    items: {
      type: 'object',
      properties: {
        id: text('编号：C1、C2…（证据链 refs 引用）'),
        role: {
          type: 'string',
          enum: ['fault', 'trigger', 'caller', 'expected'],
          description: 'fault 出错点、trigger 触发条件、caller 调用方、expected 对照的正确写法',
        },
        file: text('文件（相对项目根）'),
        start: { type: 'number', description: '起始行（按现在的文件，含临时日志）' },
        end: { type: 'number', description: '结束行（一段最多 30 行，一般 5~15 行）' },
        marks: {
          type: 'array',
          description: '要高亮的地方，一处一项',
          items: {
            type: 'object',
            properties: {
              line: { type: 'number', description: '哪一行' },
              text: text('那一行里真正出错的那几个字（照文件原样，例如 left === 0），不写整行'),
              note: text('行尾说明，20 字以内，例如「提前返回，派发走不到」'),
              level: {
                type: 'string',
                enum: ['fault', 'related', 'skipped'],
                description: 'fault 出错、related 相关的条件和变量（默认）、skipped 没执行到',
              },
            },
            required: ['line'],
          },
        },
      },
      required: ['id', 'file', 'start', 'end'],
    },
  },
  quotes: {
    type: 'array',
    description:
      '日志和命令输出的原文引用，一条一项，正文和证据链用编号引用。不要转述：log 写行号由面板取原文（自己读的日志文件写 file），run 原样复制；只是描述就写 kind: note（报告上标成「描述」，不要把日志原文塞进 note）。原文对不上来源拒收',
    items: {
      type: 'object',
      properties: {
        id: text('编号：Q1、Q2…'),
        kind: {
          type: 'string',
          enum: ['log', 'run', 'note'],
          description:
            'log 日志（用户贴的，或自己读的日志文件）、run 这个对话里跑过的命令输出、note 描述（截图、用户说的）',
        },
        file: text(
          'log：自己找到、读过的日志文件路径（相对项目根或绝对路径），start~end 写文件里的行号；用户贴在报告上的日志不写',
        ),
        from: { type: 'number', description: 'log：用户在第几份报告（报告 #n）上贴的日志；不写取最近一次' },
        start: {
          type: 'number',
          description: 'log：第几行（「你贴的日志」的行号；写了 file 是文件里的行号）',
        },
        end: { type: 'number', description: 'log：到第几行（一条最多 30 行）' },
        text: text('run：原样复制的输出；log：可以不写，写了要和那几行逐字对上；note：描述'),
        highlight: {
          type: 'array',
          items: { type: 'string' },
          description: '原文里的关键值（例如 left=0），要在原文里逐字出现',
        },
      },
      required: ['id', 'kind'],
    },
  },
  selfChecks: {
    type: 'array',
    description:
      'Agent 亲手验证（自证）：你自己在现场（编辑器、PIE、单测、测试脚本）观察、构造复现或验证修复的，一条一项，报告上单列「Agent 亲手验证」，面板据此算「还没验到」。原文先原样放进 quotes（kind: run / log），这里用 refs 引用编号；actual 写的关键值（键=值、数字、引号里的字）要在被引用的那次工具输出里找得到，对不上拒收。method: script 的通过没有由面板从测试报告（succeeded）取。测试脚本改前 red、改后 green，影响面也都有验证记录时，用户确认修复就同时算验证通过',
    items: {
      type: 'object',
      properties: {
        id: text('编号：V1、V2…'),
        proves: text('证明什么，一句话（例如「换色失败时旧材质被留在组件上」）'),
        env: {
          type: 'object',
          description: '在哪验的；工具输出里带世界 / 地图时面板按它改',
          properties: {
            kind: {
              type: 'string',
              enum: ['editor', 'pie', 'game', 'server', 'device', 'unit', 'other'],
              description:
                'editor 编辑器世界、pie 编辑器里跑游戏、game 独立游戏、server 服务端、device 真机日志、unit 单测',
            },
            map: text('地图 / 场景名'),
          },
        },
        method: {
          type: 'string',
          enum: ['flow', 'inject', 'direct', 'script'],
          description:
            'flow 按玩家操作走真实流程、inject 构造出错条件（只说明「这样会错」，真实环境怎么出现的还要另验）、direct 直接调接口、script 跑测试脚本',
        },
        when: { type: 'string', enum: ['before', 'after', 'both'], description: 'before 改前、after 改后、both 都有' },
        expect: text('期望'),
        actual: text('实际看到的关键值，照输出原样写（例如 AppliedSlotCount=0）'),
        refs: {
          type: 'array',
          items: { type: 'string' },
          description: '引用的原文编号（quotes 里 kind: run / log 的 Q1…）',
        },
        hops: {
          type: 'array',
          items: { type: 'string' },
          description: '覆盖了调用栈的哪几跳（S3）：direct / inject 按它算；flow / script 不用写',
        },
        areas: {
          type: 'array',
          items: { type: 'string' },
          description: '验了方案影响面的哪几条（照报告里的 area 写）',
        },
        verdict: {
          type: 'string',
          enum: ['red', 'green', 'fail', 'observe'],
          description: 'red 改前如期失败、green 改后通过、fail 没过、observe 只是观察',
        },
      },
      required: ['id', 'proves', 'method', 'refs', 'verdict'],
    },
  },
  expectVsActual: {
    type: 'array',
    description: '期望和实际：一个值一项（根因、验证用）',
    items: {
      type: 'object',
      properties: {
        what: text('什么值、什么行为'),
        expected: text('应该是'),
        actual: text('实际是'),
        ref: text('证明实际值的原文编号，例如 Q1'),
      },
      required: ['what', 'expected', 'actual'],
    },
  },
  reproKind: {
    type: 'string',
    enum: ['user', 'constructed', 'test'],
    description:
      '复现用的是什么：user 用户的数据 / 环境、constructed 自己构造的数据（只算推演，不能当排除假设的依据）、test 测试用例',
  },
  codeRef: {
    type: 'object',
    description: '旧写法，一段关键代码；优先写 codeRefs',
    properties: {
      file: text('文件（相对项目根）'),
      start: { type: 'number', description: '起始行' },
      end: { type: 'number', description: '结束行' },
      mark: { type: 'number', description: '出错的那一行（高亮）' },
    },
    required: ['file', 'start', 'end'],
  },
  changes: {
    type: 'array',
    description:
      '选定方案的具体改动：一个文件一项，写这个文件要改什么（一两句，一件事）；files 没写时按它补。交 fix 时改写成实际改了的每个文件（含测试）：what 写改了什么，why 写为什么这么改，面板和实际 diff 对上给用户看，改了却没写的会退回',
    items: {
      type: 'object',
      properties: {
        file: text('文件（相对项目根）'),
        what: text('改什么'),
        why: text('为什么这么改（交 fix 时必写：这处改动怎么解决根因、为什么这样写）'),
        isNew: { type: 'boolean', description: '新建的文件' },
      },
      required: ['file', 'what'],
    },
  },
  next: text('补充说明：下一步还打算查什么'),
  logPlan: {
    type: 'array',
    description:
      '论证阶段：这一轮要加的临时日志（前缀 [排查-<主题>]），一次加够让用户复现一次就能定论：每个待验证的假设至少一处能判真假的，调用栈每一跳一处路标；每处写加在哪、打什么、对应哪个假设',
    items: {
      type: 'object',
      properties: {
        id: text('编号：L1、L2…（打出来的日志带上这个编号）'),
        file: text('文件（相对项目根）'),
        line: { type: 'number' },
        fn: text('函数'),
        print: text(
          "要加的那一行语句原文，以 [排查-<主题>] L<n> 开头，例如 console.log('[排查-金额] L1 shipping=', o.shipping, typeof o.shipping)；不写描述",
        ),
        hypothesis: text('对应的假设编号（H1），或「路标」（标出走到了调用栈哪一跳）'),
        hop: text('挂在调用栈的哪一跳（S2）：用户贴回日志后面板在树上标出这一跳打没打'),
      },
      required: ['file', 'print'],
    },
  },
  collect: {
    type: 'object',
    description: '论证 / 验证阶段：用户怎么复现、日志在哪、过滤条件、每种结果说明什么（验证阶段写看到什么算修好了）',
    properties: {
      steps: { type: 'array', items: { type: 'string' }, description: '复现步骤，一步一项' },
      where: text('日志在哪：日志文件路径、控制台、浏览器开发者工具'),
      filter: text('过滤条件，例如 [排查-拖线]'),
      expect: text('论证：判定表，每个假设看到什么算证实或排除、都对不上时看路标停在哪一跳；验证：看到什么算修好了'),
      outcomes: {
        type: 'array',
        description: 'expect 的结构化写法（优先写这个）：一种结果一项，see 看到什么、means 说明什么',
        items: {
          type: 'object',
          properties: {
            see: text('看到什么'),
            means: text('说明什么'),
            match: {
              type: 'object',
              description: '可核对的写法：日志计划的某处出现了 / 没出现（面板拿到日志后自己判断对上了哪一项）',
              properties: {
                point: text('日志计划编号，例如 L2'),
                seen: { type: 'boolean', description: 'true 出现了、false 没出现' },
              },
              required: ['point', 'seen'],
            },
          },
          required: ['see', 'means'],
        },
      },
    },
    required: ['steps', 'expect'],
  },
}

/** 原来的几段文字字段 */
const TEXT_PROPS = {
  symptom: text('现象：期望 vs 实际、触发、环境和版本、频率、从什么时候开始'),
  repro: text('复现：命令 / 测试 / 操作和本轮的真实输出、复现率'),
  location: text('模块和层；调用栈也可以写在 stack 里'),
  evidence: text('证据链：现象 ← 日志原文或测试输出 ← 代码 path:line 的条件或赋值'),
  gist: text(
    '一句白话结论（根因、方案阶段必填，60 字以内）：不写代码名、资源名、标志位，读完就知道哪坏了、为什么坏、用户看到什么。例：「旧客户端包里壁炉缺了 4 个色槽的材质，换色整批失败，所以颜色不变、按钮也选不上。」报告卡片的第一句就是它',
  ),
  rootCause: text(
    '根因的技术结论，一句话：在〈什么条件下〉，`文件:行` 的 `代码`〈做错了什么〉，所以〈现象〉；还没证实就写成「假设：……，用 X 确认」。因果的每一步写进 chain，排除别的方向的依据写进 hypotheses（status: excluded），都不要塞进这里',
  ),
  confirmed: {
    type: 'boolean',
    description: '根因已经用日志或测试证实；只是假设时写 false',
  },
  excluded: text('已排除的方向和依据'),
  fix: text('修法补充说明（候选方案写在 options 里）'),
  files: {
    type: 'array',
    items: { type: 'string' },
    description: '选定方案要改的文件（相对项目根），收尾时按它核对',
  },
  risk: text('风险补充（影响面写在 impact 里）'),
  verify: text('验证计划：复现用例 + 影响面逐条怎么验证'),
}

/** update_bug_case（ADR 0046）：随查随记的档案草稿 */
const BUG_CASE_TOOL = {
  name: 'update_bug_case',
  title: '记 Bug 档案',
  description:
    '用户报的 Bug：查的过程中把查到的记进档案草稿（现象、调用栈、时间线、归因、假设、影响面、候选方案……），传哪个字段就换掉哪个字段，数组整组传，没变的不用重写。草稿跨轮次保留，submit_diagnosis 交的就是这份档案：交之前把这个阶段要的字段一次记全；返回现在在哪个阶段、交报告前还缺什么（全列出来）。自己在现场验过的（编辑器、PIE、单测、测试脚本）记进 selfChecks；方案确认、修完后用 result 记下结果（回归测试、复现用例改前改后、影响面逐条的验证），收尾时面板按它核对。',
  inputSchema: {
    type: 'object',
    properties: {
      ...TEXT_PROPS,
      ...CASE_PROPS,
      result: {
        type: 'object',
        description: '修完的结果（方案确认、改完之后写）',
        properties: {
          reproBefore: text('复现用例改前的输出'),
          reproAfter: text('改后的输出'),
          impactChecks: {
            type: 'array',
            description: '影响面逐条的验证：area 照报告里的影响面写',
            items: {
              type: 'object',
              properties: {
                area: text('影响面'),
                command: text('命令或操作'),
                output: text('本轮输出'),
              },
              required: ['area'],
            },
          },
          regressionTests: {
            type: 'array',
            items: { type: 'string' },
            description: '回归测试：测试文件或用例名；没法自动化的写手工步骤',
          },
          commands: {
            type: 'array',
            items: { type: 'string' },
            description:
              '能在项目根直接跑的回归测试命令原文（最多 5 条，你在这个对话里跑过、改前失败改后通过的那几条，例如 npx vitest run src/a.test.ts）。面板会在改前的代码和现在的代码上各跑一次，真实输出给用户看；交 fix 前写好的，复核通过时用户确认修复就同时算验证通过',
          },
          runs: text('偶发问题：跑了几次、坏了几次'),
        },
      },
    },
  },
}

/**
 * submit_diagnosis：参数表只留档案里没有的几项。档案字段的说明只在 update_bug_case 里写一份——两边各抄一份时
 * 37 个字段一字不差、多占 5600 token，每次请求都带着。直接把档案字段写在这里的旧会话照收（shared/bug/diagnosis.ts）
 */
const DIAGNOSIS_TOOL = {
  name: 'submit_diagnosis',
  title: '交诊断报告',
  description:
    '用户报的 Bug：每到一个关口交一份报告，用户在弹窗里同意、标疑问或贴日志，结果作为新消息交给你。报告的内容取自档案：档案字段（现象、调用栈、根因、日志计划、方案、changes……）一律先用 update_bug_case 记，一次记全这个阶段要的，再调这个工具交，这里只写 phase、whatChanged、fromChat、answers。按阶段走，每个阶段交之前档案里要有：evidence 论证（根因还没证实：hypotheses、logPlan 要加的日志、collect 怎么复现和每种结果说明什么，每一轮都要重新记；用户同意后加日志、复现，拿到日志再分析，可以多轮）→ cause 根因（证据链齐了、confirmed: true，gist、attribution、rating 都写了，用户同意才往下）→ plan 修复方案（候选修法比较、files、verify，用户确认才改代码）→ fix 修复（修完交，changes 改记成实际改了的每个文件：what 改了什么、why 为什么这么改，面板取实际 diff 给用户看；用户对代码标了疑问就逐条判断：对的改代码、stance: adopted，不对的用事实反驳、stance: disagree，再交 fix；用户确认修复才验证）→ verify 验证（result 记了修完的结果，collect 只写还要用户补的验证、看到什么算修好了；测试脚本改前红、改后绿、影响面都验了的，确认修复时就合进去、不用交）。按阶段和级别检查缺什么：缺了会退回，一次列全缺的字段和下一步调哪个工具。交完结束这一轮，用户回复之前不要改任何文件。用户提了意见后把改了的字段记进档案再交，answers 按编号逐条回答。用户没点报告、在对话里直接和你聊着定了新的做法，就带 fromChat 交新的一版，让报告跟上对话（用户在对话里确认过的写 confirm: true，面板记为确认后接着往下走），不要让报告停在旧的一版。版本号由面板定：按意见修改、阶段往下走还是同一版，回到更早的阶段或换掉确认过的方案才升一版；跟用户说第几版照返回里的写。',
  inputSchema: {
    type: 'object',
    properties: {
      phase: {
        type: 'string',
        enum: ['evidence', 'cause', 'plan', 'fix', 'verify'],
        description:
          '这一份的阶段：evidence 论证、cause 根因、plan 修复方案、fix 修复（修完给用户看代码）、verify 验证',
      },
      whatChanged: text('第 2 份起：相比上一份改了什么，一两句（写在报告最上面）'),
      fromChat: {
        type: 'object',
        description:
          '用户没在报告上点、而是在对话里直接和你聊着定了（换了修法、让你照新的改、说已经修好了）时带上：面板把上一份报告之后用户在对话里说的话原样附进这一版，你不用抄；上一份还在等确认也能交，会顶掉它。用户在对话里明确让你照这个做或确认了，写 confirm: true，面板记为用户确认，交完不用结束这一轮、接着往下做（论证这一版的 confirm 不生效，加日志要用户在报告上同意）',
        properties: {
          confirm: {
            type: 'boolean',
            description: '用户在对话里明确让你照这个做、或确认过（例如「改吧」「就按这个来」「已经修好了」）',
          },
        },
      },
      answers: {
        type: 'array',
        description: '用户提了意见后再交时：按编号逐条回应用户上一轮的标注（疑问、改方案、补充信息都要）',
        items: {
          type: 'object',
          properties: {
            id: { type: 'number' },
            answer: text('查了什么、结论、补了什么证据或改了哪一节'),
            stance: {
              type: 'string',
              enum: ['adopted', 'explained', 'disagree', 'used'],
              description:
                'adopted 采纳并改了、explained 解释清楚不用改、disagree 不同意（写理由）、used 补充信息已用上（写用在哪一节、对结论有没有影响）',
            },
          },
          required: ['id', 'answer'],
        },
      },
    },
    required: ['phase'],
  },
}

/** request_logs：同意加日志后，加好了日志、自己复现不了，请用户复现贴日志 */
const REQUEST_LOGS_TOOL = {
  name: 'request_logs',
  title: '请用户复现',
  description:
    '用户报的 Bug：用户同意了论证那一版的日志计划、你按计划加好临时日志，自己又复现不了时调用：写这次实际加的位置和复现步骤，面板请用户复现、贴日志。调用后结束这一轮，日志会作为新消息交给你。自己能复现（跑测试、跑命令）就不用调，分析后直接交下一版。',
  inputSchema: {
    type: 'object',
    properties: {
      added: {
        type: 'array',
        items: { type: 'string' },
        description: '这次实际加的日志位置，例如「L1 src/a.ts:212」',
      },
      collect: CASE_PROPS.collect,
    },
    required: ['added'],
  },
}

/** 执行一次 submit_diagnosis：不是用户报的 Bug 子对话时没有这个工具 */
function callDiagnosis(o: Orchestra, a: Record<string, unknown> | undefined) {
  const r = o.diagnose
    ? o.diagnose(a ?? {})
    : {
        ok: false,
        info: '这里不用交诊断报告：只有用户报的 Bug 子对话要交。按派给你的事直接做。',
      }
  return {
    content: [{ type: 'text', text: r.info }],
    ...(!r.ok && { isError: true }),
  }
}

/** 执行一次 request_logs */
function callRequestLogs(o: Orchestra, a: Record<string, unknown> | undefined) {
  const r = o.requestLogs
    ? o.requestLogs(a ?? {})
    : { ok: false, info: '这里不用请用户复现：只有用户报的 Bug 子对话要。' }
  return {
    content: [{ type: 'text', text: r.info }],
    ...(!r.ok && { isError: true }),
  }
}

/** 执行一次 update_bug_case */
function callBugCase(o: Orchestra, a: Record<string, unknown> | undefined) {
  const r = o.bugCase ? o.bugCase(a ?? {}) : { ok: false, info: '这里没有 Bug 档案：只有用户报的 Bug 子对话要记。' }
  return {
    content: [{ type: 'text', text: r.info }],
    ...(!r.ok && { isError: true }),
  }
}

/** 面板工具注册表的条目：三件都只给用户报的 Bug 子对话（Orchestra.diagnose） */
export const DIAGNOSIS_TOOLS: PanelTool[] = [
  {
    name: DIAGNOSIS_TOOL.name,
    when: (o) => !!o.diagnose,
    def: () => DIAGNOSIS_TOOL,
    hint: (_o, at) =>
      at === 'child'
        ? 'update_bug_case 查的过程中随查随记 Bug 档案（报告的内容都先记在这里，修完也用它记结果）、submit_diagnosis 按阶段把档案交成报告（论证、根因、修复方案、修复、验证）、等用户同意再往下、request_logs 加好日志请用户复现、'
        : '',
    call: callDiagnosis,
  },
  { name: BUG_CASE_TOOL.name, when: (o) => !!o.diagnose, def: () => BUG_CASE_TOOL, call: callBugCase },
  { name: REQUEST_LOGS_TOOL.name, when: (o) => !!o.diagnose, def: () => REQUEST_LOGS_TOOL, call: callRequestLogs },
]
