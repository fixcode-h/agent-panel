/**
 * 编译编辑器目标前看编辑器开没开（2026-12-11 实跑导出：编辑器开着就编 XxxEditor，编译几分钟后 LNK1104 链接失败，
 * 白等一轮还要用户关编辑器重编）。不拦：编译那一段照样能查出代码错误，只在交出去时先说清链接会失败，
 * 让 Agent 当下就请用户关编辑器或改用 Live Coding。进程列表走 server/exec/orphans.ts 的同一份
 */
import path from 'node:path'
import { listProcesses } from '../exec/orphans.ts'
import { isUeBuildCommand } from '../../shared/test-steps.ts'

/** 编的是编辑器目标：Build.bat 的目标名以 Editor 结尾（XxxEditor Win64 Development），或 -Target=XxxEditor */
export const buildsEditorTarget = (command: string) =>
  isUeBuildCommand(command) && /(^|[\s"'=])\w*Editor["']?\s+(Win64|Linux|Mac)\b|-Target=["']?\w*Editor\b/i.test(command)

/** 编辑器进程（不算 -Cmd 命令行版本：它是跑完就退的工具，不会一直占着 DLL） */
const EDITOR_PROC = /(^|[\\/"\s])(UnrealEditor|UE4Editor)(\.exe)?(?=["\s]|$)/i

const uprojectOf = (cmd: string) => /([^\s"'\\/]+\.uproject)\b/i.exec(cmd)?.[1]?.toLowerCase()

/**
 * 编辑器开着时的那一句（没开、不是编辑器目标、列不出进程时返回空）。
 * 编译命令和编辑器都带 .uproject 时只认同一个项目的编辑器：别的项目的编辑器开着不影响这次链接
 */
export async function editorOpenNote(commands: string[], list = listProcesses): Promise<string> {
  const builds = commands.filter(buildsEditorTarget)
  if (!builds.length) return ''
  const procs = [...(await list()).values()].filter((c) => EDITOR_PROC.test(c))
  if (!procs.length) return ''
  const wanted = new Set(builds.map(uprojectOf).filter(Boolean))
  const hit = procs.some((c) => {
    const p = uprojectOf(c)
    return !wanted.size || !p || wanted.has(path.basename(p))
  })
  if (!hit) return ''
  return '注意：UE 编辑器现在开着，这次编的是编辑器目标，编译到链接时编辑器占着的 DLL 写不进去（LNK1104）。现在就请用户关掉编辑器（或改用编辑器里的 Live Coding），不用等编译失败再说；编译阶段的代码错误照样会报出来。'
}
