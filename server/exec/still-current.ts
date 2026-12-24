/**
 * 停在等下一句的 CLI 进程还配不配得上现在的选择：从 runner.ts 拆出来（文件行数上限，见 docs/lessons/file-caps.md）。
 * 对不上时保活的进程不再接消息，这一轮结束后按新的选择重开。角色、全局说明这些规则变没变在 rules-watch.ts
 */
import { apiBaseUrl } from '../../shared/cli/api-vendors.ts'
import type { Agent, Settings, Task } from '../../shared/schema.ts'
import { convRun } from '../../shared/providers/redirect.ts'
import { runChanged, runCliSettings, type AgentRun } from '../../shared/settings.ts'
import { loadedSettings } from '../settings.ts'
import { replyLang } from '../../shared/prompt-lang.ts'
import { taskLog } from '../tasks/log.ts'

export function makeStillCurrent(a: {
  task: Task
  found: Agent
  settings: Settings
  /** 这个进程启动时用的是谁家的哪个模型（resolveTarget 定的） */
  run: AgentRun
  cwd: string
}) {
  const { task, found, settings, run, cwd } = a
  // 启动这一轮时的选择；执行中换了 CLI/模型/强度，或者面板语言变了（系统提示词和 mod 的环境变量固定在
  // 这个进程里，新消息的提醒却是新语言），结束时都不能还停在旧进程上等下一句
  const startLang = replyLang()
  const startBug = String(task.bug?.kind === 'report')
  // 快速模式是 CLI 设置（输入框的闪电也改它），在进程启动时定（Codex 的 -c、Claude Code 开头的设置）：换了要重开
  const fastOf = (s: Settings) => String(runCliSettings(s, run).options.fast === true)
  const startFast = fastOf(settings)
  // 同一家供应商在设置里换了地址、换了密钥：id 没变，旧进程手里还是原来的，请求会继续发到旧地址、用停掉的那把
  const doorOf = (s: Settings) => {
    const { api } = runCliSettings(s, run)
    return api ? [apiBaseUrl(api), api.authHeader, api.apiKey].join('\n') : ''
  }
  const startDoor = doorOf(settings)
  return () => {
    // 按现在的设置算：执行中改了全局三档、供应商用哪个 Agent 跑，页面上已经按新的显示，这个进程就不能再接下一句
    const latest = loadedSettings() ?? settings
    const now = convRun(found, task, latest)
    // 这一轮里开了独立分支：进程还在原目录里，不能再等下一句，结束后在新目录里重开
    const wt = task.worktree?.state === 'active' ? task.worktree.path : ''
    const diff = [
      // 同名模型换了一家供应商也算：接着用旧进程，请求还会发到原来那家
      ...(runChanged(run, now)
        ? [
            ['cli', run.cli, now.cli],
            ['api', run.api, now.api],
            ['model', run.model, now.model],
            ['effort', run.effort, now.effort],
          ]
        : []),
      // 只写改没改：值里有密钥，不能进日志
      ['provider', '', doorOf(latest) === startDoor ? '' : '地址或密钥改过'],
      ['lang', startLang, replyLang()],
      ['fast', startFast, fastOf(latest)],
      ['cwd', cwd, wt || cwd],
      // 用户在子对话里发了 /bug：标成用户报的 Bug 后要有 submit_diagnosis，旧进程的工具列表里没有，重开
      ['bug', startBug, String(task.bug?.kind === 'report')],
    ].filter(([, was, is]) => (was ?? '') !== (is ?? ''))
    // 对不上就会结束这个进程、按现在的选择重开：记下是哪一项、前后各是什么，偶发重开时诊断文件里能直接看出原因
    if (diff.length)
      taskLog(
        task.id,
        '等下一句的 CLI 和现在的选择对不上',
        Object.fromEntries(diff.map(([k, a, b]) => [k, `${a} → ${b}`])),
      )
    return !diff.length
  }
}
