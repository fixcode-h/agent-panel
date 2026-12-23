/**
 * 保存时的重复检测（设计稿 6.2）：同 id、中文名很像、命令去掉参数后一样、用同一段脚本。
 * 撞上了由用户在保存弹窗里选「更新它」还是「另存为新工具」，面板不自己合并
 */
import { isOff, type CustomTool, type ToolDraft, type ToolEntry, type ToolScope } from './schema.ts'
import { t } from '../i18n.ts'

export interface ToolDup {
  id: string
  name: string
  scope: ToolScope
  version: number
  /** 为什么算重复（给人看） */
  why: string
  /** 同 id：只能更新或改 id */
  sameId: boolean
  /** 用户停用着的：更新它也不会跟着启用，弹窗里要说一声 */
  off?: boolean
}

/** 命令的指纹：去掉占位符、引号、多余空白，统一大小写和斜杠 */
export function commandPrint(cmd: string) {
  return cmd
    .replace(/\{\{[^}]*\}\}/g, ' ')
    .replace(/["'`]/g, '')
    .replaceAll('\\', '/')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

/** 中文名的相似：去掉空白和标点后一样，或者一个包含另一个（「导表」和「导表工具」） */
const nameKey = (s: string) => s.replace(/[\s\p{P}]/gu, '').toLowerCase()
const similarName = (a: string, b: string) => {
  const x = nameKey(a)
  const y = nameKey(b)
  return !!x && !!y && (x === y || (Math.min(x.length, y.length) >= 2 && (x.includes(y) || y.includes(x))))
}

export function findDups(draft: Pick<ToolDraft, 'id' | 'name' | 'run'>, entries: ToolEntry[]): ToolDup[] {
  const out: ToolDup[] = []
  const print = commandPrint(draft.run.command)
  for (const e of entries) {
    const has: CustomTool | undefined = e.tool
    if (!has) continue
    const why: string[] = []
    const sameId = has.id === draft.id
    if (sameId) why.push(t('id 一样'))
    if (similarName(has.name, draft.name)) why.push(t('名字很像'))
    if (print && commandPrint(has.run.command) === print) why.push(t('命令一样（不算参数）'))
    if (draft.run.script?.text && has.run.script?.text?.trim() === draft.run.script.text.trim()) why.push(t('脚本一样'))
    if (why.length)
      out.push({
        id: has.id,
        name: has.name,
        scope: e.scope,
        version: has.version,
        why: why.join(t('、')),
        sameId,
        ...(isOff(e) ? { off: true } : {}),
      })
  }
  // 同 id 的排最前：它决定了只能「更新」
  return out.sort((a, b) => Number(b.sameId) - Number(a.sameId))
}
