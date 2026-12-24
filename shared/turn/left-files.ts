import type { FileChange, TurnChanges } from '../schema.ts'

/**
 * 一轮改动里现在还在的文件。撤销有两种记法：整轮撤的记在 revertedAt 上，在右栏一个个撤的记在 undone 上，两种都要减掉；
 * 整轮撤的时候没有留底、没动的那几个还在（ADR 0112）。
 * 「这一轮还有没有改动」「撤光了没有」都问这里：只看 revertedAt 的话，一个个撤光的会被当成还改着
 */
export const leftFiles = (c: TurnChanges | undefined): FileChange[] =>
  c?.files.filter(
    (f) => !c.undone?.includes(f.path) && (!c.revertedAt || !!c.unkept?.some((u) => u.path === f.path)),
  ) ?? []

/**
 * 一轮改动里现在还在、又算得上「它改的」的文件：不是 git 的项目里命令改了、没有留底的（unkept 的 command）去掉（ADR 0112），
 * 它们多半是编译、测试的产物。要不要再评审、改动是不是撤光了都按这份看
 */
export function leftEdits(c: TurnChanges | undefined): FileChange[] {
  const byCommand = new Set(c?.unkept?.flatMap((u) => (u.why === 'command' ? [u.path] : [])))
  return leftFiles(c).filter((f) => !byCommand.has(f.path))
}
