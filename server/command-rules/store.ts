import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  addRun,
  ruleViews,
  verdictOf,
  type CommandPin,
  type CommandRule,
  type CommandRuleView,
  type CommandVerdict,
} from '../../shared/command-rules/index.ts'
import { outputOf } from '../../shared/command-rules/output.ts'
import { commandKey, runSegments } from '../../shared/command-scope.ts'
import { DATA_DIR, onReset } from '../store.ts'
import { log } from '../log.ts'

/**
 * 按项目记「命令在哪跑」的规则（ADR 0103 第 3.4 节，原来只记上一次用时的 command-times）：
 * `npm run build`、`tsc`、`cargo build` 这类「时长看项目」的命令，前台正常跑完时记下用时和输出字数，最近几次里过半
 * 超过一分钟（或输出过长）下次在前台跑时长命令守卫就拦下、让它交给 run_background；后来变快了自己翻回去。
 * 用户在项目设置里固定的（总是面板跑 / 总是前台）优先。只记前台命令工具（CLI 自己的 Bash / PowerShell）：交给面板的本来就在面板跑。
 * 存在数据目录的 command-rules.json，按项目 id 分开；每个项目只留最近的 MAX_KEYS 个名字（用户固定的不删）
 */
const MAX_KEYS = 200
const FILE = () => path.join(process.env.AGENT_PANEL_DATA ?? DATA_DIR, 'command-rules.json')

type Data = Record<string, Record<string, CommandRule>>
let data: Data | null = null // 模块状态：会话，跟着进程或连接一起没
let timer: ReturnType<typeof setTimeout> | null = null
// 整份数据被换掉（还原升级前的备份）：读过的不作数，攒着没写的也不写了，免得盖掉刚换上的
onReset(() => {
  if (timer) clearTimeout(timer)
  timer = null
  data = null
})

function load() {
  if (data) return data
  try {
    data = JSON.parse(readFileSync(FILE(), 'utf8')) as Data
  } catch {
    data = {}
  }
  return data
}

/** 攒一秒再写：一轮里连着跑好几条命令时只写一次；写失败只记日志，不影响对话 */
function save() {
  if (timer) return
  timer = setTimeout(() => {
    timer = null
    try {
      mkdirSync(path.dirname(FILE()), { recursive: true })
      writeFileSync(FILE(), JSON.stringify(data ?? {}))
    } catch (e) {
      log.warn('command-rules', '命令规则没能写盘', { error: (e as Error).message })
    }
  }, 1000)
  timer.unref?.()
}

/**
 * 记一次正常跑完的前台命令（卡住、失败、被停的调用方不要记，见 server/exec/runner.ts）：整条命令里只有一段不是快命令时才记
 * （`cd web && npm run build` 记 npm run build；`npm ci && npm run build` 分不清是哪段慢，不记）。
 * 输出字数只在整段都是它自己的时候记：后面接了 head、写进了文件、混着别的命令的，量到的不是它的
 */
export function noteCommandRun(projectId: string, command: string, run: { ms: number; chars?: number }) {
  if (!projectId || !command.trim() || !(run.ms > 0)) return
  const keys = [...new Set(runSegments(blankMultiline(command)).map(commandKey).filter(Boolean))]
  if (keys.length !== 1) return
  const mine = (load()[projectId] ??= {})
  const chars = run.chars !== undefined && outputOf(command, keys[0]) === 'whole' ? { chars: run.chars } : {}
  const next = addRun(mine[keys[0]], { ms: run.ms, ...chars, at: new Date().toISOString() })
  // 重新插入放到最后：超过上限时删最早的（用户固定的留着）
  delete mine[keys[0]]
  mine[keys[0]] = next
  const loose = Object.keys(mine).filter((k) => !mine[k].pin)
  for (const k of loose.slice(0, Math.max(0, Object.keys(mine).length - MAX_KEYS))) delete mine[k]
  save()
}

/**
 * 跨行的引号内容（`git commit -m "…多行说明…"`、`node -e "…多行脚本…"`）整段换成空引号：
 * 按行拆段时这些正文会被当成一条条「命令」，实跑里记出过 `b`、`path`、`co-authored-by: claude code` 这种键
 */
export function blankMultiline(cmd: string) {
  return cmd.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, (m) => (m.includes('\n') ? '""' : m))
}

/** 这一段命令在这个项目里按规则在哪跑（用户定的 > 学到的）；没有结论返回 undefined（长命令守卫用） */
export function commandVerdict(projectId: string, seg: string): CommandVerdict | undefined {
  const key = projectId ? commandKey(seg) : ''
  return key ? verdictOf(load()[projectId]?.[key], key) : undefined
}

/** 项目设置里的列表。以前记下、现在不再当成一条命令的名字（`python -`、`select-object 60`）已经不起作用，不列；用户固定过的照列 */
export function listCommandRules(projectId: string): CommandRuleView[] {
  return ruleViews(load()[projectId] ?? {}).filter((r) => r.pin || commandKey(r.key))
}

/**
 * 固定一条命令在哪跑（pin 为空是取消固定）。command 可以是整条命令，按名字记（`npm run build -- --mode demo` 记 npm run build）；
 * 认不出名字的（几秒就跑完的快命令、不像命令的）返回 false
 */
export function pinCommandRule(projectId: string, command: string, pin: CommandPin | '') {
  const key = commandKey(command)
  if (!projectId || !key) return false
  const mine = (load()[projectId] ??= {})
  const cur = mine[key] ?? { runs: [] }
  const { pin: _old, ...rest } = cur
  // 取消固定、又没有记过用时的：整条删掉，列表里不留空行
  if (!pin && !rest.runs.length) delete mine[key]
  else mine[key] = pin ? { ...rest, pin } : rest
  save()
  return true
}

/** 删掉一条：记下的用时和固定一起清掉，之后重新学 */
export function forgetCommandRule(projectId: string, key: string) {
  const mine = load()[projectId]
  if (!mine || !(key in mine)) return
  delete mine[key]
  save()
}

/** 测试用：丢掉内存里的副本，下次从文件重读 */
export function resetCommandRules() {
  data = null
}
