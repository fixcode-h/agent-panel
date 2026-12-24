/** 英文词典的一部分，键是中文原文：分析稿第 4 节的界面项（U4、U5、U7、U8、U9、U10） */
export const EN_UI_POLISH: Record<string, string> = {
  // U4 图标栏展开
  只显示图标: 'Icons only',
  图标旁显示名字: 'Show names next to icons',
  // U8 Bug 子对话行的五个点
  '排查进度：{list}': 'Investigation progress: {list}',
  // U7 诊断报告停靠、标注栏收起
  停靠到右栏: 'Dock to right panel',
  展开标注栏: 'Expand notes',
  '展开标注栏：选中左边的文字可以标注，也可以写整体意见':
    'Expand notes: select text on the left to annotate, or write overall feedback',
  '选中文字标注，或写整体意见': 'Select text to annotate, or write overall feedback',
  收起标注栏: 'Collapse notes',
  关闭诊断报告: 'Close diagnosis report',
  // U10 输入框占位写明模式
  '想问什么？这里问一句答一句': 'Ask anything. One question, one answer',
  '要做什么？交给它一路做完': 'What needs doing? Hand it over and it sees it through',
  '接着问，这里问一句答一句': 'Ask a follow-up. One question, one answer',
  '继续输入要求，交给它一路做完': 'Add a request. It will see it through',
  '这次运行做完了，等发起它的对话合回：要改哪一步，在流程图里选中它，退回重跑':
    'This run is done and waits for the chat that started it to merge. To change a step, pick it in the flowchart and rerun',
  '这次运行不再接收要求：要再做一次，从发起它的对话发起':
    'This run is over. To do it again, go to the chat that started it',
  '这次运行不再接收要求：要改哪一步，在流程图里选中它，退回重跑':
    'This run is over. To change a step, pick it in the flowchart and rerun',
  // 视频截帧拆成插件后，面板别处（表格对比、经验卡、看大图）还在用的几条
  手动: 'Manual',
  '滚轮缩放 · 拖动查看 · 双击放大 / 还原': 'Scroll to zoom · drag to pan · double-click to zoom / reset',
  还原到适应窗口: 'Reset to fit',
}
