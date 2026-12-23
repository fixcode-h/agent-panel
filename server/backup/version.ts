import { liftBugFields } from '../../shared/bug/task-bug.ts'
import { liftChildFields } from '../../shared/children/task-child.ts'
import { liftAnalysisFields } from '../../shared/tasks/task-analysis.ts'
import { liftBudgetFields } from '../../shared/tasks/task-budget.ts'
import { t } from '../../shared/i18n.ts'
import { MIN_DATA_VERSION, UPGRADE_FROM } from '../migrations/index.ts'
import { MSG_JSONL, MSG_LEGACY } from '../tasks/messages-file.ts'

/**
 * 备份的数据是不是比最低升级起点（MIN_DATA_VERSION）还旧：那些旧格式的转换已经删了，导进来看着成功，
 * 其实对话只剩用户自己发的几条、旧布局的任务整个看不到。所以导入之前就拦下，说清楚先用哪个版本转一道。
 *
 * 2026-12-23 起导出的备份带着数据版本（dataVersion），直接比；更早导出的没写，只能看内容认：
 * 每一条都是「新格式里不可能出现」的痕迹，宁可漏认也不误拦能用的备份
 */

type Raw = Record<string, unknown>
const isObj = (v: unknown): v is Raw => !!v && typeof v === 'object' && !Array.isArray(v)

/** 任务记录上还平铺着的旧字段（数据迁移 0004、0008–0011 收进子对象、并进对话的那几组）；在解析出来的副本上试，改了不要紧 */
const oldTask = (raw: Raw) =>
  'queue' in raw || liftBugFields(raw) || liftBudgetFields(raw) || liftAnalysisFields(raw) || liftChildFields(raw)

/** 旧版工作流的「阶段」、旧测试步骤的 runInParent（数据迁移 0011 换掉的） */
const oldWorkflow = (raw: Raw) => 'stages' in raw
const oldProject = (raw: Raw) =>
  Array.isArray(raw.testSteps) && raw.testSteps.some((s) => isObj(s) && 'runInParent' in s && s.scope === undefined)

const parse = (b64: string): unknown => {
  try {
    return JSON.parse(Buffer.from(b64, 'base64').toString('utf8'))
  } catch {
    // 坏文件不在这里管：导入核对内容、读任务时留档都有自己的处理
    return undefined
  }
}

/** 一个文件看得出是旧格式 */
function oldFile(rel: string, files: Record<string, string>): boolean {
  // 两代旧任务布局：所有任务一个文件、不分项目的 items/（数据迁移 0001）
  if (rel === 'tasks/tasks.json' || rel.startsWith('tasks/items/')) return true
  // 整份重写的对话文件（数据迁移 0003）；同一个对话已经有 JSONL 的不算，那份只是没挪走
  if (rel.startsWith('tasks/') && rel.endsWith(MSG_LEGACY))
    return !(rel.slice(0, -MSG_LEGACY.length) + MSG_JSONL in files)
  const some = (is: (raw: Raw) => boolean) => {
    const v = parse(files[rel])
    return (Array.isArray(v) ? v : [v]).some((x) => isObj(x) && is(x))
  }
  if (rel === 'config/workflows.json') return some(oldWorkflow)
  if (rel === 'projects/projects.json') return some(oldProject)
  return /^tasks\/(chats|projects\/[^/]+)\/[^/]+\.json$/.test(rel) && some(oldTask)
}

/** 这份备份太旧、导不进来：返回给用户看的原因和办法；能导入的返回空串 */
export function tooOldBackup(b: { dataVersion?: number; files: Record<string, string> }): string {
  const old =
    b.dataVersion === undefined
      ? Object.keys(b.files).some((rel) => oldFile(rel, b.files))
      : b.dataVersion < MIN_DATA_VERSION
  if (!old) return ''
  return t(
    '这份备份是很早的版本导出的，里面的旧格式这个版本已经转换不了，没有导入，现有的数据没有变。先退出面板，另外下载 {version}（GitHub Releases 里有），把环境变量 AGENT_PANEL_DATA 指到一个空文件夹再启动它（别让它用现在的数据目录，旧版本会把新数据存坏），在那里导入这份备份、重新导出一份，再回到这个版本导入新导出的那份。',
    { version: UPGRADE_FROM },
  )
}
