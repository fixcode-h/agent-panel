import { CustomTool, TOOL_ID, type ToolEntry } from '@shared/custom-tools/schema'
import { draftProblems } from '@shared/custom-tools/expand'
import { t } from '@shared/i18n'

/** 新建时的空白工具：各项取存盘格式的默认值，名字、id、命令留空让人填 */
export function blankTool(): CustomTool {
  const d = CustomTool.parse({ id: 'blank', name: ' ', run: { command: ' ' } })
  return { ...d, id: '', name: '', run: { ...d.run, command: '' } }
}

/** 现在还不能存的原因（按填写顺序）；taken 是同一处已有的工具，只在新建时传 */
export function saveProblems(d: CustomTool, taken?: ToolEntry[]): string[] {
  const out: string[] = []
  if (!d.name.trim()) out.push(t('还没写中文名'))
  if (taken) {
    if (!TOOL_ID.test(d.id)) out.push(t('id 要写成小写字母、数字和 -，以字母开头，至少两个字'))
    else if (taken.some((e) => e.tool?.id === d.id)) out.push(t('已经有 id 为 {id} 的工具了，换一个', { id: d.id }))
  }
  if (!d.run.command.trim()) out.push(t('还没写命令：在「运行和参数」里填'))
  return [...out, ...draftProblems(d)]
}
