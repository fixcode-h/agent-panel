/**
 * 命令回放：拿一批命令问面板现在的判断，每条是退回、弹卡、只读还是放行，不真的执行。
 * 改授权规则、守卫之前之后各跑一遍，马上看得出多弹了还是少弹了：2026-12 真实对话里的 2680 条命令，
 * 按只读名单放行那一版要弹 49%，改成只问收不回的之后是 1.8%。
 * scripts/command-replay.mjs 读本机的真实命令交给这里，单测喂自己编的命令形状（./replay-shapes.txt）
 */
import type { HookFacts } from '../../shared/hooks/index.ts'
import { commandsOf } from '../../shared/shell/commands.ts'
import { riskyCommand } from '../../shared/shell/risky.ts'
import { longDeny, pushDeny, searchSpecDeny, secretDeny, ueAutomationDeny, type GuardCtx } from '../hooks/guards.ts'
import { dangerDeny } from '../hooks/guards-danger.ts'
import { here, type PathOs } from '../hooks/shell-dirs.ts'
import { safeKind } from './auto.ts'

/** 退回：守卫不让跑，把原因交给 Agent；弹卡：请用户点；只读、放行：都不问，只读的在工具卡上另有小标 */
export type Outcome = '退回' | '弹卡' | '只读' | '放行'

export interface Verdict {
  outcome: Outcome
  /** 哪个守卫退回的（shared/hooks/builtins.ts 的 id） */
  guard: string
  /** 授权判断要问的原因；守卫先退回的也照样给，两边分开看 */
  risky: string
}

/** 只看命令就能判断的守卫，先后和 server/hooks/dispatch.ts 一样；要看文件多大、对话在哪一步的那些不在这里 */
// 模块状态：常量，加载后不改
const GUARDS: [string, (c: GuardCtx, f: HookFacts, os: PathOs) => string][] = [
  ['push-guard', pushDeny],
  ['danger-guard', dangerDeny],
  ['search-spec-guard', searchSpecDeny],
  ['long-command-guard', longDeny],
  ['ue-automation-guard', ueAutomationDeny],
  ['secret-guard', secretDeny],
]

/** 按默认设置的一个项目对话来判断：第一次推送要问，能用后台命令，没勾过「本对话不再询问」 */
export function replayCommand(command: string, root: string, os: PathOs = here()): Verdict {
  const c: GuardCtx = {
    cwd: root,
    helper: false,
    canBackground: true,
    list: () => [],
    task: {
      id: 'replay',
      parentTaskId: '',
      projectId: 'replay',
      testSteps: [],
      worktree: null,
      bug: undefined,
      grants: { rules: [] },
    },
    project: { path: root, gitPolicy: 'ask', testSteps: [] },
  }
  const facts: HookFacts = { tool: { kind: 'shell', name: 'Bash', input: { command }, path: '', paths: [] } }
  const guard = GUARDS.find(([, deny]) => deny(c, facts, os))?.[0] ?? ''
  const risky = riskyCommand(command)
  const outcome = guard ? '退回' : risky ? '弹卡' : safeKind(command) === 'readonly' ? '只读' : '放行'
  return { outcome, guard, risky }
}

/** 程序名、选项名里可能带着项目自己的名字（脚本文件名、`--工作区名`）：太长的、不像名字的都不写出来 */
const plain = (s: string, other: string) => (/^[\w.:+=-]{1,24}$/.test(s) ? s : other)

/**
 * 一条命令里有哪几种写法：实际跑了哪些程序、哪个子命令、带哪些选项，不带路径、文件名和别的值。
 * 用来归类（对好几个文件跑同样的命令只算一种）和前后两次对比
 */
export function commandShapes(command: string): string[] {
  const out = new Set<string>()
  for (const c of commandsOf(command)) {
    // done、fi 这类只是收尾的词，不是程序
    if (c.guess || /^(done|fi|esac|then|do|else)$/.test(c.prog)) continue
    const flags = (c.sub ? [...c.sub.globals.map(([k]) => k), ...c.sub.args] : c.args)
      .map((a) => /^(--?[A-Za-z][\w-]*|[A-Z][A-Z0-9_]*=)/.exec(a)?.[0] ?? '')
      .filter(Boolean)
    out.add(
      [
        plain(c.prog, '某个程序'),
        ...(c.sub?.sub ? [plain(c.sub.sub, '某个子命令')] : []),
        ...[...new Set(flags)].sort().map((f) => plain(f, '某个选项')),
        ...(c.opaque ? ['（看不出在跑什么）'] : []),
      ].join(' '),
    )
  }
  return [...out]
}
