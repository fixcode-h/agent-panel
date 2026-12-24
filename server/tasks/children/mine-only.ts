import { isPanelTool } from '../../../shared/end-turn.ts'
import type { Task, TaskMessage, ToolUse } from '../../../shared/schema.ts'
import { leftFiles } from '../../../shared/turn/left-files.ts'
import { changedSomething } from '../../exec/turn-info.ts'
import { rel } from '../../own-changes.ts'

/**
 * 快照差里没人点名的文件，是不是这个对话改的：同一个目录里父对话、用户也在改。这个对话跑过会改东西的命令、
 * 调过别的服务的工具，就算它改的；只读过、搜过的（调研、评审）只认它用编辑工具点名过的。
 * 撤回时截掉的那几轮（child.cutTurns）截的时候已经这样筛过，里面还在的都算它的
 */
export function mineOnly(tk: { messages: TaskMessage[]; child?: Task['child'] }, dir: string) {
  const tools = tk.messages.flatMap((m) => m.tools ?? [])
  const named = new Set(tools.filter((x) => x.kind === 'edit' && !x.failed).map((x) => rel(dir, x.label.trim())))
  for (const c of tk.child?.cutTurns ?? []) for (const f of leftFiles(c.turnChanges)) named.add(f.path)
  const blind = tools.some(blindEdit)
  return (files: string[]) => files.filter((f) => blind || named.has(f))
}

/** 可能改了文件、又看不出改的是哪个：会改东西的命令、MCP 工具（面板自己的不算） */
const blindEdit = (x: ToolUse) =>
  !isPanelTool(x) && (x.kind === 'run' ? changedSomething(x) : x.kind === 'other' && x.name === 'MCP')
