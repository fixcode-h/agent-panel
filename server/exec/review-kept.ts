/**
 * 不是 git 的项目（P4、SVN、没有版本管理）派评审时附的改动。和 git 那条路一样分两种：
 * - 第一次：这个对话改过的全部。P4 和工作区的 have 版本比（../p4-review-diff.ts），别的和这个对话第一次改它之前比；
 * - 复看：上一轮评审之后又改的，按留底取增量（../turn/keep/since.ts，收尾门禁用的是同一份清单）。
 *   命令行改的、二进制看不到增量：列出来、说明原因，能比的附整份。接不上上一轮的（留底清掉了、面板中途重启）退回全部，也说明原因。
 * 每次派评审都记下这一刻，下一次从这里比起
 */
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ReviewDiff } from '../../shared/engine/host.ts'
import type { Project, Task } from '../../shared/schema.ts'
import { log } from '../log.ts'
import { ownFiles, rel as relOf } from '../own-changes.ts'
import { CONTEXT, CONTEXT_SHORT, p4DiffMisses, p4DiffOf, p4ReviewDiff, REVIEW_MAX } from '../p4-review-diff.ts'
import { p4Runner } from '../p4-split.ts'
import { HANDOFF_DIR } from '../store.ts'
import { keptNames } from '../turn/keep/ledger.ts'
import { keptDiffOf, keptSince, keptWhole, markReview, type KeptChange } from '../turn/keep/since.ts'
import { detectVcs } from '../vcs/detect.ts'
import { claimed, p4Semantic } from './review-semantic.ts'
import { generatedFile, WHOLE } from './review-since.ts'

/** covers：项目里的这些文件（all 是全部）已经在这份里了，版本管理外的那一份不用再列（server/vcs/baseline.ts） */
export type KeptReviewDiff = ReviewDiff & { covers?: 'all' | string[] }

/** 评审差异太长时把完整差异存进交接目录，提示词里只给文件列表和路径 */
export async function keepLongDiff(
  taskId: string,
  d: Pick<ReviewDiff, 'snapshot' | 'head' | 'stat' | 'diff' | 'what' | 'note'> & { full: string },
  semantic = '',
): Promise<ReviewDiff> {
  const { full, ...kept } = { ...d, semantic }
  if (d.diff || !full) return kept
  const dir = path.join(HANDOFF_DIR, taskId)
  await mkdir(dir, { recursive: true })
  // 留底的标记里有冒号，不能当文件名；只取开头几个字又都一样，用时间
  const name = /^[0-9a-f]{12}/.exec(d.snapshot)?.[0] ?? String(Date.now())
  const file = path.join(dir, `review-${name}.diff`)
  await writeFile(file, full)
  return { ...kept, file }
}

/** 一份差异按长度取：完整的放得下就用完整的，放不下换少带几行上下文的，再放不下就空着（存成文件） */
async function fitted(of: (context: number) => Promise<string>) {
  const full = await of(CONTEXT)
  const diff = full.length <= REVIEW_MAX ? full : await of(CONTEXT_SHORT)
  return { full, diff: diff.length <= REVIEW_MAX ? diff : '' }
}

export async function keptReviewDiff(
  task: Task,
  project: Project,
  since?: string,
  named?: string[],
): Promise<KeptReviewDiff | null> {
  const dir = project.path
  // 先记下这一刻再取差异：取的时候又被改了的，下一次还看得到
  const m = await markReview(task, dir).catch((e: Error) => {
    log.warn('task', '派评审时没记下这一刻，下次复看只能看整份', { task: task.id, error: e.message })
    return { mark: '', files: [...ownFiles(task, dir)] }
  })
  const { vcs } = await detectVcs(dir)
  // 没在留底的（工作流运行）：P4 还能和库里的版本比，别的只有版本管理外那一份（server/vcs/baseline.ts）
  if (!m && vcs !== 'p4') return null
  const snapshot = m?.mark ?? ''
  const files = named?.map((f) => relOf(dir, f)).filter(Boolean)
  const x: Input = { task, project, dir, vcs, files, own: m?.files ?? [...ownFiles(task, dir)] }
  let note = ''
  if (since) {
    const r = await keptSince(task, dir, since, { accepted: task.mergedAt }).catch((e: Error) => ({
      lost: `现在读不出来：${e.message}`,
    }))
    if ('files' in r) return { ...(await increment(x, snapshot, r.files)), covers: 'all' }
    note = `上一轮评审接不上了：${r.lost}。所以这次附的不是增量，是全部改动，上一轮看过的也在里面，要整份再看一遍。`
  }
  const d = await whole(x, snapshot)
  return d && { ...d, note }
}

interface Input {
  task: Task
  project: Project
  dir: string
  vcs: string
  /** 交接单点名的 */
  files?: string[]
  /** 这个对话改过的 */
  own: string[]
}

const semanticOf = (x: Input, files: string[]) =>
  p4Semantic(x.dir, files, x.project).catch(
    (e: unknown) => `## 二进制文件的语义差异\n整理出错：${(e as Error).message}`,
  )

/** 全部改动 */
async function whole(x: Input, snapshot: string): Promise<KeptReviewDiff | null> {
  // 有留底、现在没差别的是撤回去了：不列给评审，点了名才说
  const known = await keptNames(x.task.id, x.dir)
  if (x.vcs === 'p4') {
    // 问不到 P4 时说不清撤没撤，照样全列
    const left = x.files ? undefined : await keptWhole(x.task, x.dir, x.vcs).catch(() => undefined)
    const own = x.files ?? x.own.filter((f) => !left || !known.has(f) || left.some((c) => c.path === f))
    const d = await p4ReviewDiff(x.dir, own)
    const what = '这次改过的文件的改动（p4 diff，和工作区的 have 版本比）'
    return keepLongDiff(x.task.id, { ...d, snapshot, what }, d.stat ? await semanticOf(x, own) : '')
  }
  const all = (await keptWhole(x.task, x.dir, x.vcs)) ?? []
  const list = x.files ? all.filter((f) => x.files!.includes(f.path)) : all
  // 改过、却没有留底的（清掉了、分叉出来的对话）：列出来，让评审直接读文件
  const bare = (x.files ?? x.own).filter((f) => !list.some((c) => c.path === f) && (x.files || !known.has(f)))
  const plain = (f: string) => `${f}（${known.has(f) ? '现在和改之前一样' : '没有留底，直接读文件'}）`
  const { full, diff } = await fitted((n) => keptDiffOf(x.task.id, readable(list), n))
  const stat = [...list.map((f) => line(x.dir, f)), ...bare.map(plain)]
  const what = '这次改过的文件的改动（和这个对话第一次改它之前比）'
  const d = await keepLongDiff(x.task.id, { snapshot, what, stat: stat.join('\n'), diff, full })
  return { ...d, covers: readable(list).map((f) => f.path) }
}

/** 上一轮评审之后又改的 */
async function increment(x: Input, snapshot: string, changed: KeptChange[]): Promise<ReviewDiff> {
  const noDelta = changed.filter((f) => f.whole && !generatedFile(f.path)).map((f) => f.path)
  // 点名了、上次之后却没再动过的：是自己改过的就说没再改；不是自己改的没有「上一轮」可比，和看不到增量的一样给整份
  const extra = (x.files ?? []).filter((f) => !changed.some((c) => c.path === f))
  const still = extra.filter((f) => x.own.includes(f))
  const rest = [...noDelta, ...extra.filter((f) => !still.includes(f))]
  const p4 = x.vcs === 'p4' && rest.length > 0
  const run = p4Runner(x.dir)
  const { full, diff } = await fitted(async (n) =>
    [
      await keptDiffOf(x.task.id, readable(changed), n),
      p4 && (await p4DiffOf(run, rest, n).then((d) => d && `# 看不到增量的几个，是整份（和 have 版本比）\n${d}`)),
    ]
      .filter(Boolean)
      .join('\n'),
  )
  const missed = new Set(p4 ? p4DiffMisses(full, rest) : rest)
  const how = (f: string) =>
    !missed.has(f)
      ? '差异里是整份'
      : !existsSync(path.join(x.dir, f))
        ? '已删除'
        : p4 && claimed(f)
          ? '后面有语义差异'
          : changed.find((c) => c.path === f)?.whole === 'binary'
            ? '给不出差异，只知道改过'
            : '没有可比的，直接读文件'
  const stat = [
    ...changed.filter((f) => !noDelta.includes(f.path)).map((f) => line(x.dir, f)),
    ...rest.map((f) => {
      const why = changed.find((c) => c.path === f)?.whole
      return `${f}（${why ? `${WHOLE[why]}，` : ''}${how(f)}）`
    }),
    ...still.map((f) => `${f}（上一轮之后没再改）`),
  ].join('\n')
  const what = rest.length ? '上一轮评审之后改过的文件' : '上一轮评审之后的增量'
  const note = rest.length ? '看得到增量的只给增量；看不到的在列表里写了原因，这几个文件要整份看。' : ''
  const semantic = p4 && rest.some(claimed) ? await semanticOf(x, rest) : ''
  return keepLongDiff(x.task.id, { snapshot, what, note, stat, diff, full }, semantic)
}

/** 有差异可看的：生成的文件只列不附 */
const readable = (files: KeptChange[]) => files.filter((f) => !f.whole && !generatedFile(f.path))

function line(dir: string, f: KeptChange) {
  const born = f.pieces[0] && 'gone' in f.pieces[0].from
  const how = f.whole ? WHOLE[f.whole] : !existsSync(path.join(dir, f.path)) ? '已删除' : born ? '新建' : ''
  return `${f.path}${how && `（${how}${f.whole ? '，直接读文件' : ''}）`}${f.whole ? '' : ` | +${f.add} -${f.del}`}`
}
