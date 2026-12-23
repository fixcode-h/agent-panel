/**
 * 读留底：一段（一轮）里改了哪些文件、增删几行、差异、某一轮之前的内容（ADR 0112）。
 * 段的编号写成 `keep:<对话 id>/<段 id>`，放在 TurnChanges.spans 里：和 git 快照的写法一样是 {from, to} 一串，
 * 几轮拼起来、只撤其中一段都不用另写一套；退回旧版面板时它当成一个找不到的 git 对象报错，不会读坏对话
 */
import type { FileChange } from '../../../shared/schema.ts'
import type { Unkept } from '../../../shared/turn/unkept.ts'
import { t } from '../../../shared/i18n.ts'
import { countLines, unifiedDiff } from '../../exec/unified.ts'
import type { TreeSpan } from '../../exec/git.ts'
import { getBlob, readSpan, type Manifest, type Snap, type Step } from './store.ts'

const REF = /^keep:([\w-]+)\/([\w-]+)$/

export const keptSpan = (taskId: string, id: string): TreeSpan => ({
  from: `keep:${taskId}/${id}`,
  to: `keep:${taskId}/${id}#end`,
})
export const isKept = (s: TreeSpan) => s.from.startsWith('keep:')

export interface LoadedSpan {
  /** 留底存在哪个对话名下：分叉出来的对话带着原来那个对话的编号 */
  owner: string
  span: Manifest
}

export const KEPT_GONE = () => t('这一轮的留底已经清掉了（对话归档过，或者太久没动），看不到差异，也撤不了')

/** 按先后取出这几段；有一段清掉了就抛错：缺一段还接着算，撤出来的内容是错的 */
export async function loadSpans(spans: TreeSpan[]): Promise<LoadedSpan[]> {
  return Promise.all(
    spans.map(async (s) => {
      const m = REF.exec(s.from)
      const span = m && (await readSpan(m[1], m[2]))
      if (!m || !span) throw new Error(KEPT_GONE())
      return { owner: m[1], span }
    }),
  )
}

/** 一份留底的内容；null 是当时没有这个文件 */
export async function snapBytes(owner: string, s: Snap): Promise<Buffer | null> {
  if ('gone' in s) return null
  const buf = 'h' in s ? await getBlob(owner, s.h) : undefined
  if (!buf) throw new Error(KEPT_GONE())
  return buf
}

/** 这一步两头都有留底（能看差异、能撤） */
export const kept = (s: Step) => !('why' in s.from) && !('why' in s.to)

/** 这个文件有一步没有留底：为什么 */
export function whyNot(steps: Step[]): Unkept['why'] | undefined {
  for (const s of steps) for (const x of [s.from, s.to]) if ('why' in x) return x.why
  return undefined
}

/** 一段里改了哪些文件、各增删几行；没有留底的行数写 0，另外列在 unkept 里 */
export async function spanFiles(owner: string, span: Manifest): Promise<{ files: FileChange[]; unkept: Unkept[] }> {
  const files: FileChange[] = []
  const unkept: Unkept[] = []
  for (const [path, f] of Object.entries(span.files)) {
    const why = whyNot(f.steps)
    const n = { add: 0, del: 0 }
    if (why) unkept.push({ path, why })
    else
      for (const s of f.steps) {
        const c = countLines(await snapBytes(owner, s.from), await snapBytes(owner, s.to))
        n.add += c.add
        n.del += c.del
      }
    files.push({ path, ...n })
  }
  return { files, unkept }
}

/** 这几个文件最后是新建、修改还是删掉了（和 git 那份 spansNameStatus 同一个口径） */
export async function keptStatus(spans: TreeSpan[], files: string[]) {
  const out = new Map<string, 'added' | 'modified' | 'deleted'>()
  const want = new Set(files)
  for (const { span } of await loadSpans(spans))
    for (const [p, f] of Object.entries(span.files)) {
      if (!want.has(p) || !f.steps.length) continue
      const born = out.has(p) ? out.get(p) === 'added' : 'gone' in f.steps[0].from
      out.set(p, 'gone' in f.steps.at(-1)!.to ? 'deleted' : born ? 'added' : 'modified')
    }
  return out
}

/** 差异，按先后拼起来；file 不给就是全部文件 */
export async function keptDiff(spans: TreeSpan[], file?: string): Promise<string> {
  const parts: string[] = []
  for (const { owner, span } of await loadSpans(spans))
    for (const [p, f] of Object.entries(span.files)) {
      if (file !== undefined && p !== file) continue
      for (const s of f.steps)
        if (kept(s)) parts.push(unifiedDiff(p, await snapBytes(owner, s.from), await snapBytes(owner, s.to)))
    }
  return parts.filter(Boolean).join('\n')
}

/** 一个文件在这几段之前的内容：null 是那时没有这个文件，undefined 是这几段没动过它、或者没有留底 */
export async function keptBefore(spans: TreeSpan[], file: string): Promise<Buffer | null | undefined> {
  for (const { owner, span } of await loadSpans(spans)) {
    const first = span.files[file]?.steps[0]
    if (first) return 'why' in first.from ? undefined : snapBytes(owner, first.from)
  }
  return undefined
}
