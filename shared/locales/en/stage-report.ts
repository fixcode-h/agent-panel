/** 英文词典的一部分，键是中文原文：节点确认的阶段报告（submit_report，审阅弹窗的分区、决策勾选、版本） */
export const EN_STAGE_REPORT: Record<string, string> = {
  这一版你已确认: 'You approved this version',
  '这一版你改了决策，已交给 Agent 重出': 'You changed decisions in this version; sent back to the Agent to redo',
  '这一版你提了修改意见，已退回': 'You asked for changes to this version; sent back',
  '这一版你已确认，Agent 接着问下一轮': 'You approved this version; the Agent moved on to the next round',
  '这一版没有新问题，已自动通过': 'No new questions in this version, so it passed automatically',
  '没有新问题，自动通过': 'No new questions, passed automatically',
  '第 {n} 版 · 没交报告': 'Version {n} · no report submitted',
  '改了 {n} 项决策：点「确认」交给 Agent 按你的选择重出一版':
    'Changed {n} decision(s): "Approve" sends it back to the Agent to redo with your choices',
  '确认后 Agent 按报告接着做下一轮': 'After you approve, the Agent continues with the next round',
  '都按推荐：没有要改的地方就点「确认」继续': 'All as recommended: click "Approve" if nothing needs changing',
  '有标注时「确认」会把标注、意见和改了的决策一起交给 Agent 修改；标注全删掉再点才是确认通过':
    'While there are notes, "Approve" sends your notes, comments and changed decisions to the Agent to revise; delete all notes to really approve',
  已改: 'Changed',
  'Agent 推荐': 'Recommended',
  '推荐理由：{why}': 'Why: {why}',
  偏离原话: 'Differs from your words',
  '和你的原话不一致：{why}': 'Differs from what you said: {why}',
  '{n} 项 · 改了 {k} 项': '{n} items · {k} changed',
  需要你决定: 'Your decisions',
  我按规则定的: 'Decided by the Agent',
  不同意也可以改: 'You can still change these',
  '确认后接着：': 'Next after approval: ',
  方案详情: 'Plan details',
  过程记录: 'Work log',
  '（Agent 做这一步时说的话）': '(what the Agent said while working)',
  按你改的决策重出: 'Redone with your decisions',
  按你的修改意见重出: 'Redone with your feedback',
  确认上一轮后接着问: 'Next round after approval',
  '上一版你改了：{list}': 'Last version you changed: {list}',
  // 流程图节点详情里常驻的报告入口（StageReportBar）
  等你确认: 'Waiting for you',
  已确认: 'Approved',
  '改了决策，重出中': 'Decisions changed, redoing',
  已退回修改: 'Sent back for changes',
  '已确认，接着下一轮': 'Approved, next round',
  阶段报告: 'Stage report',
  '「{title}」的阶段报告': 'Stage report of "{title}"',
  '看第 {n} 版': 'View version {n}',
  查看报告: 'View report',
  '报告已经处理过了，只能查看；切版本看每一轮':
    'This report has been handled, view only; switch versions to see each round',
  '只能查看；要确认或修改，点确认卡片上的「查看结果」':
    'View only; to approve or revise, click "View result" on the confirmation card',
  '只能查看；要确认或修改，点报告栏上的「查看结果」':
    'View only; to approve or revise, click "View result" on the report bar',
  '待你决定：Agent 想问「{q}」。提问关着没有弹给你，流程照常往下走；收不回的事它先不做，会写进报告交给你定。':
    'For you to decide: the agent wanted to ask "{q}". Questions are off, so it was not shown to you and the workflow keeps going; anything that cannot be undone is left undone and goes into the report for you to decide.',
  // 工作流「待你决定」卡片（web/src/components/tasks/FlowAskCard.tsx）
  待你决定: 'For you to decide',
  '待你决定 · 已回答': 'For you to decide · answered',
  先不回答: 'Not now',
  '这次运行失败停下了，提问的节点还没做完：可以先回答，运行接着跑时会带上你的选择。':
    'This run stopped on a failure before the node that asked had finished. You can answer now; your choice is used when the run continues.',
  '这次运行暂停着，提问的节点还没做完：可以先回答，运行接着跑时会带上你的选择。':
    'This run is paused and the node that asked has not finished. You can answer now; your choice is used when the run continues.',
  '这次运行暂停着：回答以后会带着你的选择接着跑，从没完成的节点开始。':
    'This run is paused. Once you answer, it continues with your choice from the first unfinished node.',
  '提问关着，流程没有停下等你：能收回的事 Agent 先按自己的判断做，收不回的先不做、写进报告交给你定。回答后会交给它接着调整。':
    'Questions are off, so the workflow did not stop for you: the agent decides what can be undone on its own, leaves anything irreversible undone and puts it in the report for you. Your answer is sent to it so it can adjust.',
  '待你决定 {n}': 'For you to decide: {n}',
  // 运行停下以后才回答「待你决定」（shared/flow/ask-again.ts、server/tasks/flow-ask.ts）
  '待你决定 · 已按你的选择重跑': 'For you to decide · rerunning with your choice',
  '待你决定 · 已交给发起它的对话': 'For you to decide · handed to the chat that started it',
  再做一次: 'Do it again',
  按这个选择再做一次: 'Do it again with this choice',
  选好后复制: 'Choose and copy',
  复制问题和选择: 'Copy question and choice',
  问题和你的选择已复制: 'Question and your choice copied',
  '已发给发起它的对话「{title}」，由它接着做': 'Sent to the chat that started it, "{title}"; it takes over from here',
  '这次运行失败停下了，回答不会再改它的结果。':
    'This run stopped on a failure; an answer no longer changes its result. ',
  '这次运行已经做完、等合回，回答不会再改它的结果。':
    'This run has finished and is waiting to be merged; an answer no longer changes its result. ',
  '这次运行已经终止，回答不会再改它的结果。': 'This run was cancelled; an answer no longer changes its result. ',
  '这次运行的改动已经放弃，回答不会再改它的结果。':
    'The changes of this run were discarded; an answer no longer changes its result. ',
  '这次运行已经结束，回答不会再改它的结果。': 'This run has ended; an answer no longer changes its result. ',
  '「再做一次」会带着你的选择退回到「{node}」重跑，之后的节点也会重跑。':
    '"Do it again" sends the run back to "{node}" with your choice; later nodes rerun too.',
  '「再做一次」会把问题和你的选择发给发起它的对话「{title}」，由它用原来的工作流再做一次。':
    '"Do it again" sends the question and your choice to the chat that started it, "{title}", which runs the same workflow again.',
  '这次运行的另一个选择已经交给发起它的对话「{title}」了：「再做一次」会把这个也发给它，由它合在一起做，不各做一遍。':
    'Another choice from this run was already sent to the chat that started it, "{title}": "Do it again" sends this one too, and it applies them together instead of running twice.',
  '「再做一次」会把问题和你的选择发给发起它的对话「{title}」，由它把这次运行退回到「{node}」重跑。':
    '"Do it again" sends the question and your choice to the chat that started it, "{title}", which sends this run back to "{node}".',
  '它用的工作流已经删除，不能照着重跑：「再做一次」会把问题和你的选择发给发起它的对话「{title}」，由它直接按你的选择做。':
    'Its workflow has been deleted, so it cannot be run again as before: "Do it again" sends the question and your choice to the chat that started it, "{title}", which applies your choice directly.',
  '它用的工作流已经删除，没法重跑：要按你的选择做，新建一个对话，把问题和你的选择发过去':
    'Its workflow has been deleted, so it cannot run again. To apply your choice, start a new chat and send it the question and your choice',
  '发起它的对话已经删除，没有地方接着做：从回收站恢复它再来选，或者新建一个对话，把问题和你的选择发过去':
    'The chat that started it has been deleted, so nothing can take over. Restore it from the trash and choose again, or start a new chat and send it the question and your choice',
  '这是旧版的工作流任务，不能再执行：要按你的选择做，新建一个对话，把问题和你的选择发过去':
    'This is an old-style workflow task that can no longer run. To apply your choice, start a new chat and send it the question and your choice',
  '这是导入的记录，只能看：要按你的选择做，新建一个对话，把问题和你的选择发过去':
    'This is an imported record, view only. To apply your choice, start a new chat and send it the question and your choice',
  '这次运行的记录已经删除，回答交不过去：要按你的选择做，新建一个对话，把问题和你的选择发过去':
    'The record of this run has been deleted, so the answer has nowhere to go. To apply your choice, start a new chat and send it the question and your choice',
  '没能发给发起它的对话「{title}」：{why}': 'Could not send to the chat that started it, "{title}": {why}',
  '找不到这个问题，刷新一下页面再看': 'This question was not found; refresh the page and look again',
  '这次运行又接着跑了，不用再做一次：直接回答就行，会交给它接着调整':
    'This run is running again, so there is no need to do it again: just answer and it will adjust',
  这个问题已经回答过了: 'This question has already been answered',
  '上一步没有选「{label}」的项，这一步不用做。':
    'Nothing was set to "{label}" in the previous step, so this step is skipped.',
  // 需求原话对照表（web/src/components/tasks/RunNeeds.tsx）
  需求对照: 'Requirements check',
  '{by} 拆出，还没有节点标记': 'Split out by {by}, not marked by any node yet',
  未落地: 'Not done',
  已落地: 'Done',
  延期: 'Deferred',
  不做: 'Dropped',
  '{n}/{total} 已落地': '{n}/{total} done',
  '{n} 条未落地': '{n} not done',
  '{n} 条延期': '{n} deferred',
  '{n} 条不做': '{n} dropped',
}
