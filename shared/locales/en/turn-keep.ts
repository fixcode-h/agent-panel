/** 英文词典的一部分，键是中文原文：不是 git 的项目每轮改动的留底（ADR 0112）——没有留底的说明、撤销后还要告诉用户的 */
export const EN_TURN_KEEP: Record<string, string> = {
  没有留底: 'No backup',
  '命令行改的，面板没有留底，不能单独撤销':
    'Changed from the command line; the panel has no backup, so it can’t be undone on its own',
  '二进制文件，面板没有留底，不能单独撤销': 'Binary file; the panel has no backup, so it can’t be undone on its own',
  '文件太大，面板没有留底，不能单独撤销': 'File too large; the panel has no backup, so it can’t be undone on its own',
  '这个对话的留底已经到上限，这个文件没有留底，不能单独撤销':
    'This conversation has reached its backup limit; this file has no backup, so it can’t be undone on its own',
  '改之前面板没来得及留底，不能单独撤销':
    'The panel couldn’t back it up before it changed, so it can’t be undone on its own',
  '{n} 个文件没有留底（命令行改的、二进制资源这类），看不到差异，撤销时不会动':
    '{n} files have no backup (changed from the command line, binary assets and the like); no diff is available and undo leaves them alone',
  '当时问不到 P4，命令行改的文件可能没有列全':
    'P4 couldn’t be reached at the time, so files changed from the command line may be missing here',
  '另外 {n} 个没有留底的文件不会动。': ' The other {n} files have no backup and are left alone.',
  '这些文件都没有留底，撤不了': 'None of these files have a backup, so they can’t be undone',
  '有 {n} 个文件没有留底，没有动：{files}。要撤销请在编辑器或版本管理里手动处理。':
    '{n} files have no backup and were left alone: {files}. To undo them, use your editor or version control.',
  '文件已经写回去了，但 P4 那边没跟上：{reason}。恢复后请在 P4 里看一眼这几个文件的签出状态。':
    'The files were restored, but P4 didn’t follow: {reason}. Once it’s back, check these files’ checkout state in P4.',
  '{files} 已经撤销，但你同步过别人提交的新版本、还没有 resolve：签出留着，提交前先在 P4V 里 Resolve（用对方的版本或合并）。':
    '{files}: undone, but you synced a newer version submitted by someone else and haven’t resolved it yet. The checkout is kept; resolve it in P4V before submitting (accept theirs or merge).',
  '撤不干净，文件没有动：{reason}': 'It can’t be undone cleanly, so the file was left alone: {reason}',
  '另有 {n} 个文件没有留底（命令行改的、二进制资源这类），撤回后还是现在的样子。':
    ' Another {n} files have no backup (changed from the command line, binary assets and the like) and stay as they are now.',
  '这几轮改的 {n} 个文件都没有留底，撤回后还是现在的样子，要恢复请自己处理。':
    ' None of the {n} files changed in these turns have a backup; they stay as they are now, so restore them yourself if needed.',
  '这几轮改过的文件没有记录，撤回后还是现在的样子，要恢复请自己处理。':
    ' The files changed in these turns weren’t recorded; they stay as they are now, so restore them yourself if needed.',
  '这几轮没有改过文件。': ' No files were changed in these turns.',
  '项目不是 git 仓库：这里是这个对话每一轮对它的改动，按时间先后排列。':
    'The project is not a git repository: these are this conversation’s changes to the file, turn by turn in order.',
  '项目不是 git 仓库，这个对话也没有给它留底，没法知道改动前的内容，不能自动撤销':
    'The project is not a git repository and this conversation has no backup of the file, so the original content is unknown and the change cannot be reverted automatically',
  'P4 不让签出，什么都没撤：{reason}': 'P4 refused the checkout, so nothing was undone: {reason}',
  '这一轮的留底已经清掉了（对话归档过，或者太久没动），看不到差异，也撤不了':
    'This turn’s backup has been cleaned up (the conversation was archived or idle for too long), so there is no diff and it can’t be undone',
  '这些改动一部分记在 git 里、一部分是面板的留底，不能一次撤；切到「这一轮」一轮一轮地撤':
    'Some of these changes are recorded in git and some are panel backups, so they can’t be undone together; switch to "This turn" and undo them turn by turn',
}
