/**
 * 上次评审之后这个对话改了哪些文件（报告 B5，2026-12-23）。收尾门禁按它决定要不要再评（shared/review/since.ts），
 * 复看时也按它取增量的差异（real-turn.ts 的 reviewDiff），两边是同一份清单。
 *
 * 不用每轮改动记录（TaskMessage.turnChanges）直接加起来：一轮里先改文件、再派评审、拿到意见又改是常事，
 * 记录只到「这一轮」，分不清哪些在评审之前。评审开始时本来就拍了快照（TaskStep.snapshot），和现在比才准。
 * 每轮记录只用来认「是不是这个对话改的」。
 *
 * 不是 git 的项目（P4、SVN、没有版本管理）派评审时记的是留底里的一个标记（ADR 0112），和现在磁盘上的比（../turn/keep/since.ts）。
 * 两种记法在 sinceReview 这里汇合，返回同样的清单，门禁和计划那边不分是哪种。
 */
import type { FileChange, Task, TaskStep, TaskWorktree } from '../../shared/schema.ts'
import type { ChangedSince } from '../../shared/review/since.ts'
import type { KeepWhy } from '../../shared/turn/unkept.ts'
import { placedFiles } from '../attachments.ts'
import { log } from '../log.ts'
import { ownFiles } from '../own-changes.ts'
import { dropSynced, filesSinceAccept, peekTurnFiles } from '../turn/changes.ts'
import { parseMark } from '../turn/keep/ledger.ts'
import { keptSince } from '../turn/keep/since.ts'
import { detectVcs } from '../vcs/detect.ts'
import { diffNames, gitHead, gitRaw, gitRun, gitSnapshot, REVIEW_SKIP, spansNumstat } from './git.ts'

/** 评审那一步上记的：从哪里比起 */
export type ReviewMark = Pick<TaskStep, 'snapshot' | 'snapshotHead' | 'startedAt'>

/** 锁文件、压缩产物这类生成的文件：评审本来就不看（见 REVIEW_SKIP），只改了它们不用再评 */
export const generatedFile = (file: string) => {
  const name = file.split('/').at(-1) ?? file
  return REVIEW_SKIP.some((p) => (p.startsWith('*') ? name.endsWith(p.slice(1)) : name === p))
}

/** 看不到增量的原因，写给评审和派评审的对话看 */
export const WHOLE: Record<KeepWhy, string> = {
  command: '命令行改的，看不到改之前',
  binary: '二进制',
  large: '太大，没有留底',
  full: '留底满了，没有留底',
  missed: '改之前没来得及留底',
}

/** files 是又改了的；lost 是接不上那次评审的原因（退回看整份）；null 是旧记录、git 清掉了快照，照原来的规则 */
export type SinceReview = { files: ChangedSince[] } | { lost: string } | null

/**
 * 上次评审之后这个对话又改了什么：git 项目按快照比，别的按留底比。
 * 一时读不出来（git 出错、P4 忽然连不上）抛错，不能当成「没改过」
 */
export async function sinceReview(
  dir: string,
  task: Parameters<typeof filesSinceReview>[1],
  mark: ReviewMark,
): Promise<SinceReview> {
  // 按那次记的是哪一种来比，不按目录看着像哪种：.git 在、git 却用不了的（没装、不信任这个目录），派评审时记的是留底；
  // git 仓库的子目录里放着 .p4ignore 的，记的是 git 快照。按目录分的话这两种每次都「接不上」，重新评审多少次都收不了尾
  if (!parseMark(mark.snapshot) && (await gitWorks(dir, mark.snapshot))) {
    const files = await filesSinceReview(dir, task, mark)
    return files && { files }
  }
  const r = await keptSince(task, dir, mark.snapshot, { accepted: task.mergedAt })
  if ('lost' in r) return r
  return {
    files: r.files.map(({ path, add, del, whole }) => ({ path, add, del, ...(whole && { whole: WHOLE[whole] }) })),
  }
}

/** 能不能按 git 比。认得出是 git 仓库、那次也拍过快照的不再试：git 一时读不出来要报错，不能退成「接不上」 */
async function gitWorks(dir: string, snapshot: string) {
  if (snapshot && (await detectVcs(dir)).vcs === 'git') return true
  const r = await gitRun(dir, ['rev-parse', '--is-inside-work-tree'])
  return r.code === 0 && r.stdout.trim() === 'true'
}

/**
 * dir 是这个对话干活的目录（独立分支的目录，或和父对话共用的项目目录）。
 * 返回 null：说不清（没有快照，或快照已经被 git 清理掉）；git 一时读不出来则抛错，不能当成「没改过」
 */
export async function filesSinceReview(
  dir: string,
  task: Pick<Task, 'id' | 'messages' | 'changes' | 'worktree' | 'mergedAt' | 'placedAttachments' | 'child'>,
  mark: ReviewMark,
): Promise<FileChange[] | null> {
  const from = mark.snapshot
  if (!from) return null
  // 快照没有引用指着，过了很久会被 git gc 清掉：没得比，按说不清算。只认 git 明说没有这个对象，超时这类不算。
  // 用 --batch-check 的输出认，不看报错的话：git 的报错跟着系统语言走，中文环境里对不上英文原句就一直「稍后再试」
  const has = await gitRaw(dir, ['cat-file', '--batch-check'], { input: Buffer.from(`${from}\n`) })
  if (has.code !== 0) throw new Error(has.stderr.trim() || '读不到上次评审时的快照')
  if (/ missing\s*$/.test(has.stdout.toString())) return null
  const to = await gitSnapshot(dir, placedFiles(task))
  if (!to) throw new Error('拍不了工作区快照')
  if (to === from) return []
  const all = await spansNumstat(dir, [{ from, to }])
  // 评审之后合父分支、拉代码带进来的不是它改的；它解决冲突时改到的照样算
  const since = Date.parse(mark.startedAt) || 0
  const head = mark.snapshotHead ?? ''
  const synced = await dropSynced(dir, all, { head, endHead: await gitHead(dir), from, to, since })
  const mine = await dropMerging(dir, synced, to)
  const allowed = await touched(dir, task, mark, to)
  return allowed ? mine.filter((f) => allowed.has(f.path)) : mine
}

/**
 * 合父分支有冲突、解完只 add 了还没提交：HEAD 没动，合进来的文件全摆在工作区里（dropSynced 认不出来）。
 * 和要合进来的那边一样的不是它改的，不然一次合并能列出几百个别人的文件要它评
 */
async function dropMerging(dir: string, files: FileChange[], to: string): Promise<FileChange[]> {
  const theirs = files.length ? await gitRun(dir, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']) : undefined
  if (theirs?.code !== 0) return files
  const differ = await diffNames(dir, theirs.stdout.trim(), to)
  return differ ? files.filter((f) => differ.has(f.path)) : files
}

/**
 * 只认这个对话碰过的文件；返回 null 就是目录里的都算它的（自己的独立分支）。
 * - 合回过父对话、之后又接着改：合回之前的已经验收过，而且新分支是从父对话最新的提交开的，只看合回之后碰过的，
 *   独立分支再加上还没合回去的（请求收尾之后、父对话合并之前改的不在那次合并里，消息的时间却比验收早）；
 * - 和父对话共用目录：别的对话也在这里改，只看自己碰过的
 */
async function touched(
  dir: string,
  task: Parameters<typeof filesSinceReview>[1],
  mark: ReviewMark,
  to: string,
): Promise<Set<string> | null> {
  const merged = task.mergedAt && task.mergedAt > mark.startedAt ? task.mergedAt : ''
  const wt = task.worktree?.state === 'active' ? task.worktree : undefined
  if (!merged && wt) return null
  const own = merged
    ? ownFiles(
        {
          messages: task.messages.filter((m) => m.at > merged),
          child: { cutTurns: task.child?.cutTurns?.filter((c) => c.at > merged) },
          changes: [],
        },
        dir,
      )
    : ownFiles(task, dir)
  // 这一轮还没结束：跑命令改的文件还没记进消息
  const now =
    (merged && wt && (await unmergedFiles(dir, wt, to))) ||
    (await (merged ? filesSinceAccept(task.id) : peekTurnFiles(task.id)))
  for (const f of now) own.add(f)
  return own
}

/**
 * 独立分支上次收下时停在哪个提交：和原分支最近的共同提交。
 * 原分支认不出来（开分支时在分离的 HEAD 上、后来被删了）返回空
 */
export async function mergePoint(dir: string, wt: Pick<TaskWorktree, 'baseBranch'>): Promise<string> {
  if (!wt.baseBranch) return ''
  const r = await gitRun(dir, ['merge-base', `refs/heads/${wt.baseBranch}`, 'HEAD'])
  return r.code === 0 ? r.stdout.trim() : ''
}

/**
 * 独立分支上还没合回父对话那边的文件：上次收下的样子（mergePoint）和 to（现在的快照）比。
 * 合父分支带进来的不算。原分支认不出来返回 undefined
 */
export async function unmergedFiles(
  dir: string,
  wt: Pick<TaskWorktree, 'baseBranch'>,
  to: string,
): Promise<Set<string> | undefined> {
  const base = await mergePoint(dir, wt)
  if (!base) return undefined
  const differ = await diffNames(dir, base, to)
  if (!differ) throw new Error('比不出独立分支上还有什么没合回去')
  return differ
}

/**
 * git 项目：上次验收之后又改了没有，这一轮里命令改的也算（消息里要到一轮结束才有，收尾就在这一轮里请求）。
 * 独立分支看还有什么没合回去，共用目录看验收之后的快照。读不出来抛错
 */
export async function changedSinceAccept(
  dir: string,
  task: Pick<Task, 'id' | 'messages' | 'worktree' | 'placedAttachments'>,
): Promise<boolean> {
  const wt = task.worktree?.state === 'active' ? task.worktree : undefined
  const to = wt && (await gitSnapshot(dir, placedFiles(task)))
  if (wt && !to) throw new Error('拍不了工作区快照')
  const files = (wt && to && (await unmergedFiles(dir, wt, to))) || (await filesSinceAccept(task.id))
  return [...files].some((f) => !generatedFile(f))
}

/**
 * 复看的差异取哪些文件：since 是上一轮评审的快照，只取那之后这个对话改过的；交接单点名的（files）一并带上，
 * 但不拿它缩小范围：漏在外面的那几个文件下一次就当看过了。返回 undefined 就是不限定（说不清是谁改的，宁可多看）
 */
export async function reviewScope(
  dir: string,
  task: Task,
  since: string,
  files?: string[],
): Promise<string[] | undefined> {
  const mark = task.steps.filter((s) => s.snapshot === since).at(-1)
  const changed = mark
    ? await filesSinceReview(dir, task, mark).catch((e: Error) => {
        log.warn('task', '认不出评审之后是谁改的文件，差异不限定范围', { task: task.id, error: e.message })
        return null
      })
    : null
  return changed ? [...new Set([...changed.map((f) => f.path), ...(files ?? [])])] : undefined
}
