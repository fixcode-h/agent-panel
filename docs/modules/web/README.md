# web：React 前端

- 状态：documented
- 职责：React 前端：项目、任务、工作流、Agent、计划、设置页面，流程图画布和对话输出
- 源码：`web/`
- 入口：`web/src/main.tsx`、`web/src/App.tsx`
- 关键词：页面、对话页、侧栏、流程图画布、设置、组件库、前端
- 更新：2026-10-25（2026-10-27 按代码复核「打开对话页的加载链路」一节：首屏 `limit=50` 与往前翻页、SSE 按版本补发增量、子对话轮询按状态分档；同日补上下文卡的「最近一次压缩」一行，实现核对自 `web/src/lib/tasks.ts`、`web/src/components/tasks/TaskMeta.tsx`；2026-11-05 补「本对话改动」按项目内 / 项目外分组，见 [conversation.md](conversation.md)）

## 职责

- 页面：项目、任务、工作流、Agent、计划、设置、图库、ComfyUI、MCP、工作总结（`web/src/pages/`，左侧报告树 + 右侧提炼面板 / 报告，见 [pages.md](pages.md)），不常用的大页面按需加载。

这份 README 只放概览和入口，各块的细节在同目录的子页面里（2026-10-31 从这份 README 原样拆出，原来全在「职责」一节）：

| 子页面                                        | 内容                                                                                                             |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| [组件库、提示与界面基础](ui-kit.md)           | `web/src/components/ui/` 的组件和写法、全局提示（toast）                                                         |
| [设置页与项目设置](settings.md)               | 设置页的搜索、内容区写法、用量统计、回收站、节内导航、可用模型、网络代理，项目设置的「AI 初始化」                |
| [角色、计划、Skills、工作总结](pages.md)      | 角色页、计划页、Skills 页、工作总结、角色和工作流的导出导入                                                      |
| [流程图画布](flow.md)                         | 工作流编辑器和任务流程图视图：浮动面板、节点卡片                                                                 |
| [对话页：输出、输入框与附件](conversation.md) | 回复显示、输入框下的信息条、提问开关、总结卡、右栏文件面板、Chat 页、发送与继续执行、元素引用、附件              |
| [运行区、执行计划与子对话](run-area.md)       | 运行区各行（工作流、最新一轮、子对话、子任务、后台命令、状态行）、执行计划面板、子任务窗口、子对话切换和独立分支 |
| [浮条、弹窗与 AI 分析](windows.md)            | 看对话的大窗口、最小化浮条、转成弹窗、AI 分析的归属和右侧功能面板、排查结论                                      |
| [侧栏与 UI 设计项目页](sidebar.md)            | 侧栏的项目行和对话行、UI 设计侧栏、UI 项目主页                                                                   |
| [对话页加载链路、字体与样式](loading.md)      | 打开对话页的加载链路和实测、加载日志、字体、Markdown 渲染与配色                                                  |
| [bugs.md](bugs.md)                            | 本模块用户报过的 Bug 索引（生成物，详情在 `bugs/`）                                                              |

## 数据访问

- 数据访问和状态：`web/src/lib/data.tsx`（路由和数据上下文）、`web/src/lib/api.ts`（接口调用）。写进契约的接口用 `web/src/lib/api/call.ts` 的 `call(ep, …)` 调，地址和返回类型来自 `shared/api-contract/`（ADR 0062），不再新写 `request<T>`。对话的运行时状态单独放在 `web/src/lib/live/store.ts`（接口和实时推送拿到的 `live` 被取下来放进去，组件经 `useLive` / `useLiveOf` 读）；列表变化、顶层对话的 live 和打开着的对话的内容都由全局事件流推来（`web/src/lib/live/events.ts`、`live/task-watch.ts`，和托盘信号共用 `live/page-stream.ts` 的一条连接；标签页开得太多时后台的让出连接，切回来补取），连不上时才退回有任务在跑时每 2.5 秒拉列表（[ADR 0063](../../adr/0063-task-live-from-server.md)）。
- 没保存的修改：有草稿的组件用 `web/src/lib/nav/unsaved.ts` 的 `useUnsaved(改过没有)` 登记（用 `UnsavedBar` 的自动登记），会带人跳到别的页面的按钮跳之前看 `hasUnsaved()`，有就提示先保存；不一层一层往下传「改过没有」。
- 组件取数据用 `web/src/lib/api/use-resource.ts` 的 `useResource`（加载中、出错、只认最后一次请求、断线重连后补取），不手写取数的 `useEffect`。要跟着服务端变的：小而勤的数据让服务端推整份（`push`），其余用 `changed` 跟着「这一类变了」的通知重取（类别登记在 `shared/live/changed.ts`，服务端调 `resourceChanged`）；按当前时间算的显示用 `web/src/lib/useNow.ts`（[ADR 0109](../../adr/0109-use-resource-and-changed-signal.md)）。
- 页面接收 app-actions 的 ui 事件：`web/src/lib/page-signal.ts` 从页面事件流（`/api/app/events`）收到 `ui` 事件后交给 `web/src/lib/ui-actions.ts` 的 `runUiAction`，按动作名找处理函数；`web/src/App.tsx` 的 `UiActions` 用 `useUiActions` 登记处理表——`navigate`（只切到 `PAGES` 里有的页面，带 id / sub）、`open_settings`（打开指定栏）、`open_project`（先关再开项目设置弹窗，已经开着时也按这次参数重开，AI 初始化从 `start` 开始）。Agent 改了设置不用推界面操作，走「设置变了」的通知（见 [设置页](settings.md)）。没登记的名字直接忽略（旧页面收到新版本服务的动作）；演示版不接 `/api/app/events`。新建 / 打开 UI 设计最终也是 `navigate` 到 `design` 页。动作本身有哪些、怎么加见 [modules/app-actions](../app-actions/README.md) 和 [ADR 0011](../../adr/0011-app-actions-for-agents.md)，这里只管前端的接收和入口。回归：`scripts/e2e/11-app-actions.mjs` 走完整链路（CLI 调 `app_do` → 动作表 → 面板接口）。

## 入口

- `web/src/App.tsx`：路由登记、侧栏、命令面板、通知；新增页面先在这里登记。
- `web/src/index.css`：主题颜色 token 和 Tailwind v4 入口。
- 对话页 `web/src/components/tasks/TaskView.tsx` 只管页面级状态和布局，按区域拆在 `web/src/components/tasks/view/`（重构文档第 13 条）：`use-task-load`（取数据、接实时推送、翻页、加载日志）、`use-task-actions`（发送、停止、继续等动作）、`use-task-panes`（右栏和各面板开合）、`rail-layout`（会话栏和右栏放不放得下），组件 `TaskHeader`、`TaskMessages`、`FollowComposer`、`ConversationDock`、`TaskSideRail`、`TaskDialogs`。新功能加进对应的那一块，不往 TaskView 里堆。

## 依赖

React 19、Vite、Tailwind CSS v4、Radix UI、`@xyflow/react`、lucide 图标；`shared/` 通过别名 `@shared` 引用。

## 回归验证

- `npm run typecheck`：类型检查 + 漏翻检查（界面文案用 `t('中文原文')`，英文写进 `shared/locales/en/`，带数量的写成 `{n} {n|file|files}`，1 用前一个、其余用后一个）。
- `npm run test:unit`：`web/src/**/*.test.ts` 只测不和浏览器打交道的纯逻辑。
- 改了界面：`node scripts/ui-check.mjs`，截图在 `ui-shots/`。
- 技能页（左列表 + 右详情、文件结构）：`web/src/lib/library-tree.test.ts`（10 条：空目录、深层嵌套、父目录没单列时补目录、折叠、文件计数、旧后端只有扁平 `files` 时也能还原）；界面检查走 `scripts/ui/03-library.mjs` 的「Skill详情」「Skill详情-保存」「Skill详情-文件树」「Skill详情-目录收起」「Skill详情-附加文件」「Skill详情-附加文件保存」「Skill-AI优化」「命令详情」（Windows 上自带 chromium 启动报 `spawn EFTYPE` 时用 `CHROMIUM_PATH` 指向系统 Chrome 再跑）。
- 任务对话和设计对话的消息区按 `[data-conversation-scroll="messages"]` 定位（`scripts/ui/02-task.mjs`、`scripts/ui/04-design.mjs`），不再依赖具体的类名组合。
- 界面细则和踩过的坑见 [docs/lessons/ui.md](../../lessons/ui.md)。
- 本模块的 Bug 索引 `bugs.md` 是生成物：只新增 / 修改 `bugs/<bug-id>.md` 的元数据头，再跑 `npm run docs:bugs` 重写索引，不要手工编辑那张表（细则见 [skills/docs/project-documentation](../../../skills/docs/project-documentation/SKILL.md)「Bug 索引的生成」）。

## 待确认

- 需要在真实浏览器里验证的交互（拖线、流式滚动、弹窗定位）目前只有界面检查和端到端测试覆盖一部分，改这类交互时人工确认一遍（待确认）。
