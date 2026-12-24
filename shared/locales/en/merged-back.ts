/** 英文词典的一部分，键是中文原文：子对话已经合回父对话的改动在它自己这里撤不了（shared/turn/merged-back.ts） */
export const EN_MERGED_BACK: Record<string, string> = {
  '已经合回父对话，要撤就让父对话去撤': 'Already merged into the parent conversation; ask it to undo them',
  已合回父对话: 'Merged into parent',
  '{n} 个文件的改动已经合回父对话，撤销时不会动，要撤就让父对话去撤':
    'Changes to {n} files are already merged into the parent conversation; undo here leaves them alone, ask the parent conversation to undo them',
  '合回父对话之后又改的 {n} 个文件会恢复成合回时的样子，之后新建的会被删除；你或其他对话之后在这些文件里的改动会保留。改到同一处时不会撤销，会列出冲突。已经合回父对话的不会动，要撤就让父对话去撤。':
    'The {n} files changed since the merge into the parent conversation go back to how they were when merged, and files created since are deleted; later changes by you or other conversations in these files are kept. Where the same spot was changed, nothing is reverted and the conflicts are listed. What is already merged is left alone; ask the parent conversation to undo it.',
  已撤销合回父对话之后的改动: 'Reverted the changes made since the merge into the parent conversation',
  撤销合回父对话之后又改的文件: 'Revert the files changed since the merge into the parent conversation',
  恢复成上次合回父对话时的样子: 'Restore to how it was at the last merge into the parent conversation',
  '「{path}」会恢复成上次合回父对话时的样子，已经合回去的不会动。':
    '"{path}" goes back to how it was at the last merge into the parent conversation; what is already merged is left alone.',
  '有 {n} 个文件的改动已经合回父对话，撤回后还在，要撤就让父对话去撤。':
    ' Changes to {n} files are already merged into the parent conversation and stay after the rewind; ask it to undo them.',
  '重新生成这条回复：撤回最后一条消息，再原样发一次；已经合回父对话的改动不会动':
    'Regenerate this reply: rewind the last message and send it again as is; changes already merged into the parent conversation are left alone',
  '它的改动都撤掉了，没有要合并的：要重做就发消息告诉它，不做了就去父对话右栏点「解决」':
    'All its changes were undone, so there is nothing to merge: send it a message to have it redone, or click “Resolve” in the side pane of the parent if you no longer need it',
  '改动都撤掉了，用户点了「解决」不再重做，什么都没有交付':
    'All its changes were undone and the user clicked “Resolve” instead of having it redone; nothing was delivered',
  '改动都撤掉了，还没重做': 'All changes undone, not redone yet',
  '改动都撤掉了，没有交付': 'All changes undone, nothing delivered',
  '改动都撤掉了，分支已删除': 'All changes undone, branch deleted',
  '已解决：改动都撤掉了，没有交付': 'Resolved: all changes were undone, nothing delivered',
  '要重做就在这里发消息告诉它；不做了就去父对话右栏点「解决」':
    'Send it a message here to have it redone, or click “Resolve” in the side pane of the parent if you no longer need it',
  '你结束了一次运行，在等你决定接下来怎么办': 'You ended a run; waiting for you to decide what to do next',
  '发消息告诉它接着做还是不做，它不会自己往下推':
    'Send a message to tell it whether to go on; it will not move ahead on its own',
  '查不出上次合回父对话时的样子，文件没有动':
    'Could not find out how the file was at the last merge into the parent conversation, so it was left alone',
}
