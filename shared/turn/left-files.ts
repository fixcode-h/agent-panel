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
