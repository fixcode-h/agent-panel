/**
 * 把找到的一条换成教训。页面也用它：勾选时就能算出记下以后 Agent 看不看得到（shared/lessons.ts 的 unseenAtStart）
 */
import { ymd } from '../../datetime.ts'
import { newLessonId } from '../../lessons.ts'
import { lessonExtras, ProjectLesson } from '../../schema.ts'
import { purposeOf } from '../capture.ts'
import { specificPurpose } from '../push.ts'
import type { HistoryItem } from './types.ts'

/** 起因里最多写几个日期：说过很多次的写最近的 */
const CAUSE_DAYS = 3

/**
 * 起因：用户说过几次、都是哪天。只写这些、不写原话——教训默认跟着仓库提交，全组都看得到，
 * 对话里随口说的（骂人的、提到谁、贴的口令）不该跟着进去；原话留在本机，页面上照样能看。
 * 交给 Agent 看的，不翻译
 */
export function historyCause(i: Pick<HistoryItem, 'quotes'>): string {
  const days = [...new Set(i.quotes.map((q) => ymd(new Date(q.at))))].slice(-CAUSE_DAYS).join('、')
  return i.quotes.length > 1 ? `用户说过 ${i.quotes.length} 次，最近是 ${days}` : `用户 ${days} 说的`
}

/** 跑哪些命令时真的会提醒：存的是「目的」（`npm run test:e2e`），和当场捕获的一样；只有程序名的（`git`）会对上它的所有命令，不存 */
export const watchedCommands = (commands: string[]) => [...new Set(commands.map(purposeOf))].filter(specificPurpose)

/** 换成一条教训；带了超长的路径这类存不进去的，返回原因 */
export function lessonOf(i: HistoryItem): { l: ProjectLesson; why?: undefined } | { l?: undefined; why: string } {
  const now = new Date().toISOString()
  const r = ProjectLesson.safeParse({
    ...lessonExtras(),
    id: newLessonId(),
    title: i.title,
    rule: i.rule,
    cause: historyCause(i),
    paths: i.paths,
    tags: [],
    enabled: true,
    source: 'user',
    taskId: i.quotes.at(-1)!.task,
    createdAt: now,
    triggers: { commands: watchedCommands(i.commands), errors: [], intents: [] },
  })
  return r.success ? { l: r.data } : { why: r.error.issues.map((x) => x.message).join('；') }
}
