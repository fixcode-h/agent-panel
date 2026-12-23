/**
 * 自动放行来源（重构设计 2026-12-18 第 4.1 节）：一个请求不用弹卡就能放行的几种理由，按下面登记的顺序问，第一个命中的说了算。
 * CLI 的权限请求（server/exec/ask-request.ts）和面板自己发起的授权（./gate.ts 的 grantGate：插件确认、自建工具、启动工作流、
 * 门禁放行）都只问这一份；以前这串判断在五个文件里各写一遍，有的认工作流自带授权、有的不认。
 * 每种来源在对话里怎么显示登记在 shared/grants/sources.ts（按 via）。新加一种：GrantVia 加一个值，这里和那边各加一条
 */
import { t } from '../../shared/i18n.ts'
import { presetFor } from '../../shared/grants/preset.ts'
import { grantAllowed } from '../../shared/grants/store.ts'
import type { GrantVia, Task } from '../../shared/schema.ts'
import { flattenLoops } from '../../shared/shell/loops.ts'
import { blankQuoted, splitTop } from '../../shared/shell/parse.ts'
import { readOnlyCommand } from '../../shared/shell/read-only.ts'
import { riskyCommand } from '../../shared/shell/risky.ts'
import { takePassed } from './passed.ts'

/** 要判断的请求 */
export interface AutoSpec {
  /** 规则键；空串表示这个请求不能按规则放行（也就不给「本对话不再询问」） */
  rule: string
  /** 规则给人看的说法 */
  label: string
  /** 请求的标题（记录那一行里写） */
  title: string
  /** 发起请求的执行记录 id（认节点自带的授权） */
  step: string
  /** 运行命令的请求：命令原文 */
  command?: string
  /** 只是查找、读文件的工具（CLI 定义里 toolNames.read 那几个） */
  readOnly?: boolean
  /** 不确认的那一档权限的名字（CLI 定义里 autoAllow 的权限）；不是这一档时为空 */
  skipAll?: string
}

/** 命中的来源：via 决定小标怎么显示，text 是对话里留的那一行 */
export interface AutoHit {
  via: GrantVia
  label: string
  text: string
  /** 能撤销的规则键（按规则放行的才有） */
  rule?: string
}

type GrantTask = Pick<Task, 'mode' | 'workflowId' | 'workflows' | 'testSteps'> &
  Partial<Pick<Task, 'id' | 'grants' | 'steps' | 'workflowName' | 'flowRun'>>

interface AutoSource {
  id: GrantVia
  check: (task: GrantTask, spec: AutoSpec) => AutoHit | undefined
}

const command = (task: GrantTask, spec: AutoSpec) =>
  spec.command ? safeCommand(task, { kind: 'command', command: spec.command }) : ''

// 模块状态：常量，加载后不改
const SOURCES: AutoSource[] = [
  {
    // 工作流或正在跑的节点自带的授权（WorkflowFields.grants / FlowNode.grants）：写明是哪个工作流给的
    id: 'preset',
    check(task, spec) {
      const preset = presetFor(task, spec.rule, spec.step)
      if (!preset) return undefined
      const name = task.workflowName || task.flowRun?.workflowName || ''
      return {
        via: 'preset',
        label: name,
        rule: spec.rule,
        text: t('工作流「{name}」自带授权，自动允许（{rule}）：{title}', {
          name,
          rule: preset.label || spec.label || spec.rule,
          title: spec.title,
        }),
      }
    },
  },
  {
    // 用户在这个对话的授权卡上勾过「本对话不再询问」，或者开子对话时从父对话带来的
    id: 'rule',
    check: (task, spec) =>
      grantAllowed(task, spec.rule)
        ? {
            via: 'rule',
            label: spec.label || spec.rule,
            rule: spec.rule,
            text: t('按这个对话的放行规则自动允许（{rule}）：{title}', {
              rule: spec.label || spec.rule,
              title: spec.title,
            }),
          }
        : undefined,
  },
  {
    id: 'test',
    check: (task, spec) =>
      command(task, spec) === 'test'
        ? { via: 'test', label: '', text: t('是这个项目的测试步骤命令，自动允许：{title}', { title: spec.title }) }
        : undefined,
  },
  {
    id: 'vcs',
    check: (task, spec) =>
      command(task, spec) === 'vcs'
        ? {
            via: 'vcs',
            label: '',
            text: t('只是把项目里的文件签出或加进 P4，自动允许：{title}', { title: spec.title }),
          }
        : undefined,
  },
  {
    // 只读命令、只读工具都不用人点。以前只认命令：Agent 用 Glob 看一眼项目外的目录也弹卡，没人点就一直等
    // （用户 2026-12-23 的 cherry-pick 导出里等了两分钟），而同样的事写成 `ls` 命令是直接放行的
    id: 'readonly',
    check(task, spec) {
      if (command(task, spec) === 'readonly')
        return { via: 'readonly', label: '', text: t('整条都是只读命令，自动允许：{title}', { title: spec.title }) }
      return spec.readOnly
        ? { via: 'readonly', label: '', text: t('只是查找、读文件，自动允许：{title}', { title: spec.title }) }
        : undefined
    },
  },
  {
    // 只有删除、提交 / 回滚、推送、结束进程这类才要人点（用户 2026-12-21：「缩减要权限的命令，必要的才弹窗」，shared/shell/risky.ts）
    id: 'safe',
    check: (_task, spec) =>
      spec.command?.trim() && !riskyCommand(spec.command)
        ? {
            via: 'safe',
            label: '',
            text: t('不是删除、提交、推送这类要确认的命令，自动允许：{title}', { title: spec.title }),
          }
        : undefined,
  },
  {
    // 门禁刚拦过、用户在放行卡上允许了的那条命令：CLI 的权限确认不再为它弹第二张卡（./passed.ts）。
    // 排在只读、测试步骤后面：那几种本来就不弹卡，不该把这一次放行用掉
    id: 'user',
    check: (task, spec) =>
      takePassed(task.id, spec.command)
        ? { via: 'user', label: '', text: t('你刚在放行卡上允许过，不再问：{title}', { title: spec.title }) }
        : undefined,
  },
  {
    id: 'mode',
    check: (_task, spec) =>
      spec.skipAll
        ? {
            via: 'mode',
            label: spec.skipAll,
            text: t('权限是「{mode}」，自动允许：{title}', { mode: spec.skipAll, title: spec.title }),
          }
        : undefined,
  },
]

/** 这个请求不用弹卡就能放行的话，是哪种来源 */
export function autoGrant(task: GrantTask, spec: AutoSpec): AutoHit | undefined {
  for (const s of SOURCES) {
    const hit = s.check(task, spec)
    if (hit) return hit
  }
  return undefined
}

/**
 * 不用人点的命令（DeepSeek 实跑：45 分钟弹了 106 次，几乎都是 `ls`、`git status`、`rg … | head` 这类）：
 * - readonly：拆段后每段都是只读命令（redirect.ts 的 readOnlyCommand）；扔掉输出的 `2>/dev/null`、`2>&1` 不算写；
 *   带命令替换、变量、进程替换、`rg --pre` 这类能藏别的命令的不算
 * - test：和项目测试步骤里的某条命令一字不差（用户在项目设置里写的，本来就要跑）
 */
export function safeCommand(
  task: Pick<Task, 'testSteps'>,
  ev: { kind: string; command?: string },
): '' | 'readonly' | 'test' | 'vcs' {
  const raw = ev.kind === 'command' ? (ev.command ?? '').trim() : ''
  if (!raw) return ''
  if ((task.testSteps ?? []).some((s) => sameStep(raw, s.command))) return 'test'
  // for 循环摊平成普通的几段、循环变量换成普通的词（shared/shell/loops.ts）：循环体每段照常判断
  const cmd = flattenLoops(raw)
  if (p4OpenOnly(cmd)) return 'vcs'
  // 变量和家目录（`$HOME`、`~/.ssh`）多半在读项目外的东西，照常问；PowerShell 的 `2>$null` 只是扔掉输出，先去掉再看
  const bare = cmd.replace(/\s*(?:\d?>\s*(?:\/dev\/null|\$null)|\d?>&\d)/gi, '')
  // 引号里的 `~`、`(` 是字（`Write-Output '--- p4 opened (all) ---'`）；双引号里的 `$` 会展开，blankQuoted 留着它
  if (/[`$~]|[<>]\(|--pre\b/.test(blankQuoted(bare).replace(SAFE_ENV, '').replace(SAFE_VARS, ''))) return ''
  return readOnlyCommand(bare) ? 'readonly' : ''
}

/**
 * PowerShell 读环境变量（`$env:USERPROFILE`）在 Windows 上的只读命令里很常见，不能见 `$` 就问（用户 2026-12-18）。
 * 名字像凭据的（KEY、TOKEN、SECRET、PASS…）不放过：`echo $env:API_KEY` 会把密钥打进对话
 */
const SAFE_ENV = /\$env:(?![A-Za-z_0-9]*(?:key|token|secret|pass|pwd|auth|cred))[A-Za-z_][A-Za-z_0-9]*/gi // 模块状态：常量，加载后不改

/** PowerShell 管道里的当前对象和常量（`% { $_.FullName }`）：只读判断里 ForEach-Object / Where-Object 另有规则，这里不按变量挡 */
const SAFE_VARS = /\$(?:_|PSItem|true|false|null)(?![A-Za-z0-9_])/gi // 模块状态：常量，加载后不改

/** 和测试步骤是同一条命令：一字不差，或者前面只多了换目录（`cd 目录 && <步骤命令>`，模型常这样写） */
function sameStep(cmd: string, step: string): boolean {
  const want = step.trim()
  if (!want) return false
  if (cmd === want) return true
  if (!cmd.endsWith(want)) return false
  const lead = cmd.slice(0, cmd.length - want.length).trim()
  return /^(?:cd\s+(?:"[^"`$]+"|'[^'`$]+'|[^\s;&|`$<>()]+)\s*(?:&&|;)\s*)+$/.test(lead)
}

/**
 * 只是把项目里的文件签出 / 加进 P4（`p4 edit <文件>`、`p4 add <文件>`）：面板的自动签出本来就会做这件事，不用再问（用户 2026-12-18）。
 * 只认相对路径、不带 `..`、不带通配和 depot 路径的；带 `-c <编号>` 可以（放进自己的 changelist），其余选项不认。
 * submit、revert、sync 不在这里，照常问
 */
export function p4OpenOnly(cmd: string): boolean {
  if (/[`$~<>()|"'\n]|\.\.\./.test(cmd)) return false
  // 上面已经排除了引号、管道和换行，这里只剩 &&、; 连起来的几段；放后台的（&）不认
  const parts = splitTop(cmd)
  if (!parts?.length || parts.some((p) => p.op === '&' || p.op === '||')) return false
  return parts.every(({ text: part }) => {
    const w = part.split(/\s+/)
    if (w[0]?.toLowerCase() !== 'p4' || !['edit', 'add'].includes((w[1] ?? '').toLowerCase())) return false
    const args = w.slice(2)
    if (args[0] === '-c') {
      if (!/^(default|\d+)$/.test(args[1] ?? '')) return false
      args.splice(0, 2)
    }
    return (
      args.length > 0 &&
      args.every(
        (a) =>
          !a.startsWith('-') &&
          !a.startsWith('/') &&
          !/^[A-Za-z]:/.test(a) &&
          !/(^|[\\/])\.\.([\\/]|$)/.test(a) &&
          !/[*?@#%]/.test(a),
      )
    )
  })
}
