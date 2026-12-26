/**
 * 界面检查分片覆盖的源码范围：改了哪个文件就跑哪个分片（scripts/changed-tests.mjs 用它定位）。
 *
 * 每项是一组「路径前缀」：以 / 结尾表示目录（`web/src/components/tasks/` 命中它下面的所有文件），
 * 否则按完整文件路径算。一个文件可以命中多个分片（设置页同时被 05、06 覆盖；任务页拆出的
 * 02 / 02b / 02c 三片各断言一批组件，共用 TaskView / Messages 这类被多片断言的），这时命中的分片都要跑。
 *
 * 只写已经确认覆盖到的源码：没有列进来的 web/src 路径（通用 UI 组件、lib 里的公共逻辑、
 * 预置数据这类影响所有页面的）会被 changed-tests 标成「映射不出来」，提示跑全量的界面检查——
 * 宁可多跑，也不因为漏了一条映射就少跑一个会坏的页面。
 *
 * 新增分片或分片多了检查范围时**同步改这张表**：改了脚本自己也要跑对应分片，
 * changed-tests 对 scripts/ui/*.mjs 的改动按分片编号直接映射。
 * 有分片没登记、登记的分片或源码已经不在了，lint 会失败（scripts/rules-check.mjs 第 14c 条）。
 */
export const UI_SHARD_COVERS = {
  '01-composer': [
    'web/src/components/chat/',
    'web/src/pages/ChatPage.tsx',
    // 输入框占位写明模式（分析稿 U10）
    'web/src/components/tasks/composer-hint.ts',
  ],
  // 任务页拆成 02 / 02b / 02c 三片：它们都经由 TaskView 的渲染树，但断言落在不同组件上。
  // 只登记「这一片真的断言了它渲染的东西」的文件：三片登记同一批前缀时，改任何一个 TaskView
  // 下的组件都要跑三片（02-task 一片就 2 分钟）。拿不准的组件不登记：changed-tests 映射不到会
  // 提示跑全量的界面检查，宁可多跑，也不会因为少登记一条而漏跑一个会坏的页面。
  '02-task': [
    'web/src/components/tasks/TaskView.tsx',
    // 从 TaskView.tsx 拆出去的栏宽、子对话列表、已读在场、摘要节流、导出：跟着 TaskView 跑同样的分片
    'web/src/components/tasks/task-view-pane.ts',
    'web/src/components/tasks/task-view-children.ts',
    'web/src/components/tasks/task-view-presence.ts',
    'web/src/components/tasks/task-view-summary.ts',
    'web/src/components/tasks/task-view-actions.ts',
    'web/src/components/tasks/LoadTrace.tsx',
    'web/src/components/tasks/PeerMessage.tsx',
    'web/src/components/tasks/HelperCards.tsx',
    'web/src/components/tasks/HelperBriefCard.tsx',
    'web/src/components/tasks/JobDialog.tsx',
    'web/src/components/tasks/ToolDialog.tsx',
    'web/src/components/tasks/ToolRow.tsx',
    'web/src/components/tasks/LiveStats.tsx',
    'web/src/components/tasks/Evolution.tsx',
    'web/src/components/tasks/ChildSwitcher.tsx',
    'web/src/components/tasks/RunningNow.tsx',
    // 子对话行的「计划这一步 · 最后一次工具调用」（分析稿 U5）
    'web/src/components/tasks/child-line.ts',
    'shared/children/doing.ts',
    'web/src/components/tasks/Messages.tsx',
    'web/src/components/tasks/TaskMeta.tsx',
    // 输入框下的「测试记录」（dev 的「任务-测试记录」断言它）
    'web/src/components/tasks/TestRuns.tsx',
    // 输入框下的「工具与返工」（dev 的「任务-工具与返工」断言它）
    'web/src/components/tasks/ToolFailuresChip.tsx',
    'web/src/components/files/FileTree.tsx',
    'web/src/lib/tasks.ts',
    'web/src/pages/ChatPage.tsx',
  ],
  '02b-subagent': [
    'web/src/components/tasks/TaskView.tsx',
    // 子对话自己那一页的标题栏图标，和右边「状态」同一份判断
    'web/src/components/session/state-icon.tsx',
    'web/src/components/session/StatusCard.tsx',
    'web/src/components/tasks/ConversationTabs.tsx',
    // 从 TaskView.tsx 拆出去的栏宽、子对话列表、已读在场、摘要节流、导出：跟着 TaskView 跑同样的分片
    'web/src/components/tasks/task-view-pane.ts',
    'web/src/components/tasks/task-view-children.ts',
    'web/src/components/tasks/task-view-presence.ts',
    'web/src/components/tasks/task-view-summary.ts',
    'web/src/components/tasks/task-view-actions.ts',
    // 诊断报告：Bug 行的五个点（U8）、停靠到右栏、标注栏收起、方案表选定列（U7）
    'web/src/components/tasks/BugStepDots.tsx',
    'web/src/components/tasks/diagnosis-window.tsx',
    'web/src/components/tasks/review-table.ts',
    'web/src/components/tasks/ReviewDialog.tsx',
    'web/src/components/tasks/TaskFiles.tsx',
    'web/src/components/tasks/HeaderPins.tsx',
    'web/src/components/tasks/TaskMeta.tsx',
    'web/src/components/tasks/RunningNow.tsx',
    'web/src/components/tasks/Messages.tsx',
    'web/src/components/tasks/Worktrees.tsx',
    'web/src/components/tasks/ProcessPanel.tsx',
    'web/src/components/tasks/PlanPanel.tsx',
    'web/src/components/tasks/RunView.tsx',
    'web/src/components/files/FileTree.tsx',
    'web/src/lib/tasks.ts',
    'web/src/pages/ChatPage.tsx',
  ],
  '02c-element-pick': [
    'web/src/components/tasks/TaskView.tsx',
    // 从 TaskView.tsx 拆出去的栏宽、子对话列表、已读在场、摘要节流、导出：跟着 TaskView 跑同样的分片
    'web/src/components/tasks/task-view-pane.ts',
    'web/src/components/tasks/task-view-children.ts',
    'web/src/components/tasks/task-view-presence.ts',
    'web/src/components/tasks/task-view-summary.ts',
    'web/src/components/tasks/task-view-actions.ts',
    'web/src/components/tasks/TaskMeta.tsx',
    'web/src/components/tasks/Messages.tsx',
    'web/src/components/tasks/Worktrees.tsx',
    'web/src/components/tasks/ProcessPanel.tsx',
    'web/src/components/tasks/PlanPanel.tsx',
    'web/src/components/tasks/RunView.tsx',
    'web/src/components/tasks/TaskMenu.tsx',
    'web/src/components/tasks/DiffDialog.tsx',
    'web/src/components/tasks/TurnChanges.tsx',
    'web/src/components/tasks/DoneEvidenceCard.tsx',
    'web/src/components/tasks/TurnOutputsCard.tsx',
    'web/src/components/tasks/TaskHtmlCard.tsx',
    'web/src/components/tasks/html-card-layer.tsx',
    'web/src/components/tasks/ChangesTree.tsx',
    'web/src/components/tasks/MemoryChart.tsx',
    'web/src/components/tasks/RequestCard.tsx',
    'web/src/components/tasks/ChildAskCard.tsx',
    'web/src/components/files/FileTree.tsx',
    'web/src/lib/tasks.ts',
    'web/src/pages/ChatPage.tsx',
  ],
  // 运行区里的工作流行：从 02b 拆出来的一块（单步就 30 秒，要多次整页重载）
  // 诊断报告的「修复」这一步：改了哪些代码、为什么，确认了才验证
  '02f-bug-fix': [
    'web/src/components/tasks/DiagnosisDialog.tsx',
    'web/src/components/tasks/DiagnosisStages.tsx',
    'web/src/components/tasks/DiagnosisCard.tsx',
    'web/src/components/tasks/ReviewDialog.tsx',
    'shared/bug/fix-md.ts',
    'shared/bug/md.ts',
    'web/src/lib/diff-html.ts',
    'web/src/components/ui/UnifiedDiff.tsx',
  ],
  // 诊断报告的确认收放和面板复核回归测试（分析稿 B2、B9）：复核通过时修复和验证合成一次确认、自动通过的勾选
  '02h-bug-recheck': [
    'web/src/components/tasks/DiagnosisDialog.tsx',
    'web/src/components/tasks/ReviewDialog.tsx',
    'web/src/components/tasks/BugReportCard.tsx',
    'web/src/components/ui/checkbox.tsx',
    'shared/bug/recheck.ts',
    'shared/bug/auto.ts',
    'shared/bug/diagnosis-card.ts',
  ],
  // 诊断报告跟上对话：按对话交的新版、依据的原话、「不是这个意思」撤回、「可能没跟上」的提示
  '02i-bug-chat': [
    'web/src/components/tasks/DiagnosisDialog.tsx',
    'web/src/components/tasks/DiagnosisChat.tsx',
    'web/src/components/tasks/BugReportCard.tsx',
    'web/src/components/ui/chat-quotes.tsx',
    'shared/bug/chat.ts',
    'shared/bug/diagnosis-card.ts',
  ],
  // Bug 的补排查：动作条、表单、临时排查改动清单、右栏记录、不修了的确认框
  '02j-bug-probe': [
    'web/src/components/tasks/DiagnosisDialog.tsx',
    'web/src/components/tasks/ReviewDialog.tsx',
    'web/src/components/tasks/BugActionBar.tsx',
    'web/src/components/tasks/ProbeForm.tsx',
    'web/src/components/tasks/ProbeLedger.tsx',
    'shared/bug/probe.ts',
    'shared/bug/probe-schema.ts',
    'shared/bug/probe-start.ts',
  ],
  // 诊断报告的「功能结构」页签（时序图、类图、调用栈、架构页）、图的全屏查看、「安装 Archify」弹出的包装弹窗
  '02k-bug-structure': [
    'web/src/components/tasks/DiagnosisDialog.tsx',
    'web/src/components/tasks/structure-views.tsx',
    'web/src/lib/markdown/structure.ts',
    'web/src/lib/markdown/call-tree.ts',
    'web/src/lib/mermaid-fx.ts',
    'web/src/plugins/WrapDialog.tsx',
    'shared/bug/views.ts',
    'shared/bug/call-tree.ts',
  ],
  // 后台命令的「终止」（运行区、工具行、命令行窗口）和交给后台前的「运行命令」授权卡
  '02l-stop-job': [
    'web/src/components/tasks/StopJobsButton.tsx',
    'web/src/components/tasks/RunningNow.tsx',
    'web/src/components/tasks/JobDialog.tsx',
    'web/src/components/tasks/ToolRow.tsx',
    'web/src/components/tasks/GrantActions.tsx',
    'server/grants/background.ts',
    'shared/api-contract/jobs.ts',
  ],
  // 「拒绝并记住」一整圈（小标、放行规则、放行卡、子对话授权行）和「可能是面板的问题」提示行
  '02q-grant-deny': [
    'web/src/components/tasks/GrantActions.tsx',
    'web/src/components/tasks/GrantRulesButton.tsx',
    'web/src/components/tasks/ChildRequestBar.tsx',
    'web/src/components/tasks/AlertRow.tsx',
    'web/src/components/ui/grant-badge.tsx',
    'server/grants/denied.ts',
    'shared/grants/notes.ts',
  ],
  // 工作流停下以后再回答节点留下的「待你决定」：说法、选择留得住、退回重跑或交给发起它的对话
  '02r-flow-ask': [
    'web/src/components/tasks/FlowAskCard.tsx',
    'web/src/components/chat/QuestionPanel.tsx',
    'web/src/components/chat/question-draft.ts',
    'server/tasks/flow-ask.ts',
    'shared/flow/ask-again.ts',
    'shared/flow/ask.ts',
  ],
  // 诊断报告的「Agent 亲手验证」「还没验到」、脚本自证合进修复确认（ADR 0092）
  '02m-bug-self-check': [
    'web/src/components/tasks/DiagnosisDialog.tsx',
    'shared/bug/self-check.ts',
    'shared/bug/self-check-md.ts',
    'shared/bug/diagnosis-md.ts',
    'shared/bug/diagnosis-card.ts',
  ],
  // 等你操作带到达条件：逐条打勾、录一段给它、收起带进度、手动完成写明没成立的（ADR 0093）
  '02n-user-action-arrival': [
    'web/src/components/tasks/UserActionPanel.tsx',
    'web/src/components/tasks/UserActionArrival.tsx',
    'shared/user-action.ts',
  ],
  // 多标签页：每页只占一条常驻连接，开满了后台的让出、切回来补上
  '02o-many-tabs': [
    'web/src/lib/live/page-stream.ts',
    'web/src/lib/live/task-watch.ts',
    'web/src/lib/live/events.ts',
    'web/src/lib/task-stream.ts',
    'server/page-events.ts',
    'server/tasks/push/',
  ],
  // 回复边写边显示：选中的文字、点过的折行留得住，写完后和重新打开的一样
  '02p-live-reply': ['web/src/lib/markdown/live-blocks.ts', 'web/src/lib/markdown/paint.ts'],
  // 诊断报告「等你复现」的取证：放到工作区 / 还原、面板自己取日志、自动采集的环境
  '02g-bug-evidence': [
    'web/src/components/tasks/DiagnosisEvidence.tsx',
    'web/src/components/tasks/DiagnosisDialog.tsx',
    'web/src/components/tasks/ReviewDialog.tsx',
    'shared/bug/env.ts',
    'shared/bug/patch.ts',
    'shared/bug/log-watch.ts',
  ],
  // 对话里「学到经验」的卡片
  '02e-learned': [
    'web/src/components/tasks/LearnedCard.tsx',
    'web/src/components/tasks/SystemNote.tsx',
    'web/src/lib/experience-store.ts',
  ],
  '02d-workflow': [
    'web/src/components/tasks/RunningNow.tsx',
    // 授权卡勾选记忆、子对话授权行、「放行规则」浮层
    'web/src/components/tasks/GrantActions.tsx',
    'web/src/components/tasks/GrantRulesButton.tsx',
    'web/src/components/tasks/ChildRequestBar.tsx',
    'web/src/components/tasks/RunView.tsx',
    'web/src/components/tasks/Messages.tsx',
    'web/src/components/tasks/TaskView.tsx',
    // 从 TaskView.tsx 拆出去的栏宽、子对话列表、已读在场、摘要节流、导出：跟着 TaskView 跑同样的分片
    'web/src/components/tasks/task-view-pane.ts',
    'web/src/components/tasks/task-view-children.ts',
    'web/src/components/tasks/task-view-presence.ts',
    'web/src/components/tasks/task-view-summary.ts',
    'web/src/components/tasks/task-view-actions.ts',
    'web/src/components/tasks/TaskMeta.tsx',
    'web/src/components/files/FileTree.tsx',
    'web/src/lib/tasks.ts',
    'web/src/pages/ChatPage.tsx',
  ],
  '03-library': [
    'web/src/components/library/',
    'web/src/components/agents/',
    'web/src/components/workflows/',
    'web/src/pages/WorkflowsPage.tsx',
    'web/src/pages/AgentsPage.tsx',
    'web/src/pages/McpPage.tsx',
  ],
  // 「AI 优化」弹窗里的回复：生成中、生成完都和回复头的名字对齐
  '03b-assist-reply': ['web/src/components/assist/'],
  '04-design': ['web/src/plugins/PluginPage.tsx', 'web/src/components/ai-window/', 'web/src/App.tsx'],
  '05-settings': [
    'web/src/components/settings/',
    'web/src/components/usage/',
    'web/src/pages/SettingsPage.tsx',
    // 设置「插件」页的卡片、升级和删除
    'web/src/plugins/',
  ],
  // 设置「Agent 工具」（ADR 0083）：页签、技能目录和详情
  '05c-agent-tools': [
    'web/src/components/settings/agent-tools/',
    // 调用记录（ADR 0084）和其中改完自动校验那一行（ADR 0086）的演示数据
    'shared/skills/',
    'shared/api-contract/agent-tools.ts',
  ],
  // 自建工具（ADR 0082、0086）：「技能与 MCP → 工具」页签、编辑抽屉（含用途页）、保存弹窗
  '07b-custom-tools': [
    'web/src/components/projects/caps/tools/',
    'web/src/components/tasks/CustomToolSaveCard.tsx',
    'web/src/pages/McpPage.tsx',
  ],
  // 设置「MCP」：总览、检查 Agent 能拿到什么、面板自带服务的工具列表、你装的 MCP（ADR 0064）
  '05b-mcp': [
    'web/src/components/settings/mcp/',
    'web/src/components/settings/CapabilitySpecimen.tsx',
    'shared/mcp-catalog/',
    'shared/mcp-library/',
  ],
  // 设置「工具路由」的「给 Agent 的工具」、对话里代理的外部工具（ADR 0085）
  '05d-mcp-proxy': [
    'web/src/components/settings/agent-tools/ExposureGroup.tsx',
    'shared/mcp-proxy/',
    'shared/api-contract/mcp-proxy.ts',
  ],
  // 设置「挂载到 Agent」（ADR 0113）：挂载、换新、卸下、勾选、启动检查的提示；MCP 页的「外面也用」
  '05e-mounts': [
    'web/src/components/settings/mounts/',
    'web/src/lib/mounts/',
    'web/src/lib/live/mount-alerts.ts',
    'web/src/components/library/mcp/McpOutside.tsx',
    'web/src/components/ui/pick-matrix.tsx',
    'shared/mounts/',
    'shared/shared-doc/',
    'shared/live/mount-problem.ts',
    'shared/mcp-library/outside.ts',
    'shared/api-contract/mounts.ts',
    'shared/api-contract/shared-doc.ts',
    'server/mounts/',
  ],
  // 同一页的「外面能做什么」三选一、开机自动启动（ADR 0114）
  '05g-outside-perms': [
    'web/src/components/settings/mounts/PermTable.tsx',
    'web/src/components/settings/mounts/AutostartSwitch.tsx',
    'web/src/lib/mounts/use-perms.ts',
    'web/src/lib/api/use-queued-resource.ts',
    'server/external/perms.ts',
    'server/autostart/',
    'shared/external/perms.ts',
    'shared/mounts/panel-groups.ts',
  ],
  // 同一页的自动保护（信任提示）、一起用的工具，项目「能力」页的指路（ADR 0115）
  '05h-outside-guards': [
    'web/src/components/settings/mounts/Companions.tsx',
    'web/src/components/settings/mounts/ProjectGuide.tsx',
    'server/mounts/companions.ts',
    'server/mounts/project-guide.ts',
    'server/mounts/pointers/hook-tables.ts',
    'server/mcp-library/exact-entry.ts',
    'shared/mounts/companions.ts',
    'shared/mounts/guards.ts',
    'shared/mounts/guide-block.ts',
    'shared/mounts/project-guide.ts',
  ],
  // 两个标签页交叉改设置：只提交改动的字段、别处改了跟着变、正在填的不冲掉
  '05f-settings-tabs': [
    'shared/setting-fields/',
    'server/settings.ts',
    'server/routes/settings.ts',
    'web/src/lib/data-load/settings.ts',
    'web/src/lib/data-load/language.ts',
    'web/src/lib/useAutosave.ts',
    'web/src/components/settings/draft-sync.ts',
    'web/src/components/settings/settings-value.ts',
    'web/src/components/settings/use-settings-form.ts',
  ],
  '06-settings-agent': [
    'web/src/components/settings/',
    'web/src/components/ai-window/',
    'web/src/components/assist/',
    'web/src/pages/SettingsPage.tsx',
  ],
  // 接一家 API 的主路径：加供应商 → 确认三档 → 新对话直接能跑；模型选择器、「全能」配弱模型的提醒
  '06b-add-provider': [
    'web/src/components/settings/model/',
    'web/src/components/settings/ApiKeyField.tsx',
    'web/src/components/settings/DetectedApis.tsx',
    'web/src/components/ui/model-picker.tsx',
    'web/src/components/ui/run-picker.tsx',
    'web/src/components/tasks/ChatModelPicker.tsx',
    'web/src/components/tasks/WeakModelHint.tsx',
    'web/src/lib/models/',
    'shared/providers/',
    'scripts/ui/seed/providers.mjs',
  ],
  '07-projects': [
    'web/src/components/projects/',
    // 新建输入框上的「这个对话的用量上限」（分析稿 A6）
    'web/src/components/tasks/ConvBudgetChip.tsx',
    'web/src/components/layout/',
    'web/src/components/tags/',
    'web/src/pages/ProjectsPage.tsx',
    'web/src/pages/HomePage.tsx',
  ],
  // 从以前的对话里找：开始找 → 停 → 勾、改、记错了 → 记下 → 教训列表里有；供应商报错再看一次
  '07c-knowledge-history': [
    'web/src/components/projects/knowledge/history/',
    'web/src/components/projects/knowledge/ProjectKnowledgePage.tsx',
    'web/src/components/projects/knowledge/lesson-scope.ts',
    'shared/knowledge/history/',
    'scripts/ui/seed/history.mjs',
  ],
  // 四个小题合成一片：各自只有 8~13 步，固定开销（服务端 + 浏览器）占掉一半。
  // 四个分片原来各自断言的源码都登记在它名下，改哪一个都跑这一片
  '08-misc': [
    'web/src/components/ui/hint.tsx',
    // 计划面板（shared/plan/index.ts 那套数据的界面）
    'web/src/pages/SchedulesPage.tsx',
    'web/src/pages/SummaryPage.tsx',
    'web/src/components/summary/',
    'web/src/lib/summary-page.ts',
    // 工作总结的预置数据（预置的报告撑起左侧报告树，提炼给出示例分项）
    // 报告树分组、拼报告的逻辑：页面直接调，改了它就跑这一片
    'shared/summary/index.ts',
    // 对话总览和它的 Bug 视图（分组、五步进度、流程数据）
    'web/src/pages/OverviewPage.tsx',
    'web/src/components/overview/',
    'shared/overview.ts',
    'shared/bug/overview.ts',
    'shared/bug/stats.ts',
    // 流程视图的精简行和汇总
    'shared/agents/stats.ts',
    'shared/agents/flow-briefs.ts',
  ],
  '10-toast': ['web/src/lib/toast.ts', 'web/src/lib/toast-queue.ts'],
  // 手机宽度走一遍「首页 → 总览 → 点进去 → 看报告 → 确认」（分析稿 U9）
  '13-mobile': [
    'web/src/components/tasks/TaskComposer.tsx',
    'web/src/components/tasks/ChatModelPicker.tsx',
    'web/src/components/tasks/ReviewDialog.tsx',
    'web/src/components/tasks/DiagnosisDialog.tsx',
    'web/src/components/tasks/TaskView.tsx',
    // 从 TaskView.tsx 拆出去的栏宽、子对话列表、已读在场、摘要节流、导出：跟着 TaskView 跑同样的分片
    'web/src/components/tasks/task-view-pane.ts',
    'web/src/components/tasks/task-view-children.ts',
    'web/src/components/tasks/task-view-presence.ts',
    'web/src/components/tasks/task-view-summary.ts',
    'web/src/components/tasks/task-view-actions.ts',
    'web/src/pages/OverviewPage.tsx',
    'web/src/components/overview/',
  ],
  // 弹窗调整大小：只登记专门承载这套逻辑的两个文件；modal.tsx / dialog.tsx 是所有页面都用的
  // 公共外壳，不登记在这里（changed-tests 映射不到会提示跑全量界面检查，宁可多跑）
  '12-modal-resize': ['web/src/lib/modal-size.ts', 'web/src/components/ui/modal-resize.tsx'],
  // 几个小工具共用外框（frame/）：改它这几片都跑
  '14-frp': [
    'web/src/components/tools/frp/',
    'web/src/components/tools/frame/',
    'web/src/components/ui/link-chain.tsx',
  ],
  // 假云服务器：配置坏了、重启失败、部署卡住取消、下载 frpc 时停止
  '14b-frp-server': [
    'web/src/components/tools/frp/',
    'web/src/components/tools/frame/',
    'server/tools/frp/',
    'server/tools/config-file.ts',
    'shared/tools/frp/',
  ],
  '15-baidu-pan': ['web/src/components/tools/baidu-pan/', 'web/src/components/tools/frame/'],
  '16-tools': [
    'web/src/pages/ToolsPage.tsx',
    'web/src/components/tools/registry.tsx',
    'server/tools/registry.ts',
    'web/src/components/tools/frame/',
    'web/src/components/tools/gh-download/',
    'web/src/components/ui/split-pane.tsx',
    'web/src/components/ui/download-row.tsx',
  ],
  // 有后台任务在跑时更新面板：等它们、列出来、不等就停掉；退回也一样
  '18-update-jobs': [
    'web/src/components/settings/RunningJobs.tsx',
    'web/src/components/settings/UpdateSection.tsx',
    'web/src/lib/app-update.ts',
    'server/update/',
    'server/jobs/',
  ],
  // 真的代理内核 + 本机假链路：服务端的开关、断线、换线路也在这一片里从端口真发请求核对
  '17-app-proxy': [
    'web/src/components/tools/app-proxy/',
    'web/src/components/tools/frame/',
    'web/src/components/ui/link-chain.tsx',
    'server/tools/app-proxy/',
    'shared/tools/app-proxy/',
    'scripts/app-proxy/',
  ],
  // 右键菜单、批量加、改名、换程序文件、断开连接、同名提醒、别的页面上的断网提醒
  '17b-app-proxy-manage': [
    'web/src/components/tools/app-proxy/',
    'web/src/components/ui/link-chain.tsx',
    'web/src/components/ui/item-menu.tsx',
    'server/tools/app-proxy/',
    'shared/tools/app-proxy/',
    'scripts/app-proxy/',
  ],
  // 现写一个小插件装上：对话右栏页签的「带进对话」、插件登记的后台任务取消
  '19-plugin': [
    'web/src/plugins/',
    'web/src/components/chat/draft.ts',
    'web/src/components/layout/sidebar/BgJobsSidebarStatus.tsx',
    'server/plugins/',
    'server/jobs/',
  ],
}

/**
 * 分片文件名（`scripts/ui/` 下）→ 界面检查的筛选参数。
 * 用完整文件名（不带 .mjs）而不是只写编号：`02` 会同时跑 02-task / 02b / 02c / 02d 四片
 */
export const shardFilter = (file) => String(file).replace(/\.mjs$/, '')
