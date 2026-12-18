# Agent 面板 · 优化与补充清单（2026-10-26）

这份清单汇总四路调研（模块结构、可共用代码、测试与工程效率、体验与功能缺口）的结论，按优先级排好，方便逐项认领。

> **2026-10-31 更新**：这是 2026-10-26 的旧清单，之后不再追加新条目。2026-10-31 又做了一轮全面评审，结论直接在 `dev` 上分批修复，见这几个提交：`426ddbf1`「修复清扫误删子对话目录、Windows 安装包打不开等 7 个高危问题」、`6458a042`「数据存储容错、错误如实显示、外网访问和浏览器扩展加固」、`b90ed05a`「首屏更轻、流式输出更省，修复 Windows 上撤销和清扫的两个问题」（还有后续提交在做）。本清单里还没勾的条目仍然有效，认领前先按代码核对。

- 处理完一项，把该条的 `- [ ]` 改成 `- [x]`，并在该条下面追加一行「（YYYY-MM-DD 已完成 · 提交 `abc1234`）」。
- 行号是写清单时（提交 `5488fd7d`）的代码位置，改动后会偏移，认领前先按代码核对。
- 已经在做的写在第五节，不要重复认领。

## 一、重构与模块整理

- [x] **server/tasks/index.ts 一个闭包装下全部对话逻辑** — 5704 行、只导出 3 个顶层函数，其余 96 个内部函数全在 `tasksApi` 闭包里（执行位与 presence 回收、worktree、submitMerge、父子派发、后台命令、测试步骤、附件落盘、计划同步）— 证据：`server/tasks/index.ts:295`、`server/tasks/index.ts:5704`，如 `submitMerge:1358`、`startParentTests:1278`、`placeInTask:517` — 建议：拆成 `server/tasks/{live,children,merge,background,tests,uploads}.ts`，`tasksApi` 只做组装与路由 — P0
      （2026-10-31 已完成 · 提交 `2b0c2410`；按 [ADR 0033](../adr/0033-state-settle-and-tasks-split.md) 拆成 `server/tasks/` 下的工厂 + `TasksScope`，`server/tasks/index.ts` 剩 826 行）
- [ ] **演示版在后端重复实现整套 API** — `demo-backend.ts` 4191 行重写 `server/index.ts` 的 54 条路由，加 11 个 `demo-*.ts` 共 7774 行；字段只能人工对齐（已发生过一次字段漂移事故）— 证据：web/src/lib/demo/demo-backend.ts（已删）（全文）、`server/index.ts`（54 处路由）— 建议：把请求处理抽成 shared 里的纯函数（入参 = 存储 + 执行替身），demo 只提供存储/执行实现 — P0
      （2026-11-19 核对 dev `83fb75c`：短期部分（搜索、回收站、撤回分叉、回答请求等逻辑抽到 shared 共用）已做，`demo-backend.ts` 仍约 4100 行，长期部分（演示后端模拟执行）未做）
- [x] **单函数 1400 行：runAgent** — `server/exec/runner.ts:808` 到 `server/exec/runner.ts:2222` 一个函数里含 CLI 调用、重试/退避、RPC 保活、token 累加、工具块解析、交付与空回合判定、错误归类 — 证据：`server/exec/runner.ts:808`、`server/exec/runner.ts:2222` — 建议：拆成 `call` → `attempt`（含重试策略）→ `postprocess`（解析+统计+判定）三段，每段可单测 — P1
      （2026-11-19 核对 dev `83fb75c` 已完成 · 拆成 `server/exec/run-*.ts`（RunState 显式状态），`server/exec/runner.ts` 剩约 700 行，`runAgent` 基线 610 行（`scripts/structure-caps.json`））
- [x] **engine.ts 提示词拼装与流程执行混在一个 4224 行文件** — `shared/engine/index.ts:1007`–`shared/engine/index.ts:1326` 是约 20 个 `*Part()` 提示词片段，`shared/engine/index.ts:1418` 起才是节点与单元执行；`EngineHost` 接口 60 个成员全在 `shared/engine/index.ts:461`–`:722` — 证据：`shared/engine/index.ts:1007`、`shared/engine/index.ts:1418`、`shared/engine/index.ts:1817`、`shared/engine/index.ts:461` — 建议：拆出提示词目录（放 shared 下，纯字符串，可快照测）与执行核心；`EngineHost` 按能力拆成几个小接口 — P1
      （2026-11-19 核对 dev `83fb75c` 已完成 · 提示词片段在 `shared/engine/prompt-parts.ts`、固定话术在 `shared/prompt/letters/`；`EngineHost` 由 `shared/host/` 下按能力分的小接口组合（`shared/engine/host.ts`），`shared/engine/index.ts` 约 2400 行）
- [x] **shared/task.ts 里同一份对话状态有七个判定入口** — `convState:529`、`stageOf:690`、`taskStage:978`、`childHolds:744`、`childFlowAt:887`、`childActivity:1128`、`childIcon:1376`；1988 行里混了构造、计时、状态、计划、子对话流程五件事 — 证据：`shared/task.ts`（上列行号）— 建议：拆出 `task-state.ts`，`childIcon` 定为唯一对外出口，其余降为内部或删除 — P1
      （2026-11-19 核对 dev `83fb75c` 已完成 · 对话状态只从 `convState` 判定，`stageOf` / `taskStage` 由它派生，`childFlowAt` / `childActivity` 已删；运行时状态另见 ADR 0063 的 TaskLive）
- [x] **TaskView 单组件 1840 行** — 一个 `TaskView` 组件里同时做消息分块与截断、双栏宽度拖拽与本地存储、RunChecklist、ChildrenBar、WorktreeBar、FlowBar、ChatTurn、RunPhase — 证据：`web/src/components/tasks/TaskView.tsx:374`、`web/src/components/tasks/TaskView.tsx:2214`（全文件 2878 行）— 建议：主组件只留布局与数据装配，宽度/分块/子对话条目到 `lib` 与独立组件 — P1
      （2026-11-19 核对 dev `83fb75c` 已完成 · 状态收进 `web/src/components/tasks/view/use-task-*.ts`，`TaskView.tsx` 剩约 900 行）
- [ ] **task-export.ts 六种职责挤在一个 1717 行文件** — 导出/导入、统计口径、报告生成、AI 演化解析与应用、diff、演示数据 — 证据：`shared/tasks/export.ts:699`、`shared/tasks/export.ts:786`、`shared/tasks/export.ts:427`、`shared/tasks/export.ts:941`、`shared/tasks/export.ts:1197`、`shared/tasks/export.ts:1287`、`shared/tasks/export.ts:1470` — 建议：拆 `task-export/{export,import,stats,report,evolution}.ts` — P1
      （2026-11-19 核对 dev `83fb75c`：未拆，`shared/tasks/export.ts` 仍约 2200 行（只拆出了 `export-upgrade.ts`））
- [ ] **22 对 shared/server 同名文件，边界只靠名字暗示** — `accounts assist data deploy docs fix lessons library memory` 等在 `shared/` 与 `server/` 各一份，看名字分不清哪层持状态、哪层是纯逻辑 — 证据：`ls shared/*.ts` 与 `ls server/*.ts` 取交集 22 个 — 建议：共享层改成 `<领域>/core.ts` 或按领域建子目录 — P2
      （2026-11-19 核对 dev `83fb75c`：入口文件已改成 `<模块>/index.ts`、结构检查加了 twins，但 `shared/` 和 `server/` 顶层同名的仍是 22 个）
- [ ] **三个目录平铺，测试与源码混放** — `server/` 顶层 185 个 ts 里 105 个是 `*.test.ts`；`shared/` 122 个；`web/src/lib` 128 个 — 证据：`ls server/*.test.ts` 计 105 个 — 建议：按领域建子目录，测试就近或集中到 `__tests__` — P2
      （2026-11-19 核对 dev `83fb75c`：已按模块分了一批子目录，顶层不许再加文件（结构检查）；`server/` 顶层仍有 198 个 ts（其中 100 个测试））
- [x] **schema.ts 把数据定义和历史迁移绑在一起** — 2378 行里还有 5 处数据迁移（`dropLegacyAgent:155`、`moveSessions:180`、`migrateWorkflow:377`、`migrateProject:738`、`migrateTask:1891`），全通过 `z.preprocess` 挂进 schema — 证据：`shared/schema.ts:155`、`shared/schema.ts:454`、`shared/schema.ts:1891` — 建议：迁移拆 `migrations/`（放 shared 下），schema 只留当前结构 — P2
      （2026-11-19 核对 dev `83fb75c` 已完成 · 四个 `z.preprocess` 读时迁移（工作流阶段、项目单层参数、测试步骤 runInParent、任务节点下标和 queue）搬进数据迁移 0011（server/migrations/0011-legacy-shapes.ts（已删），转换在 `shared/migrations/legacy-shapes.ts`，导出文件第 6 版、旧分享包、演示版共用）；删掉角色的引用改写不是格式迁移，改成字段上的 `AgentRef` 每次读都换）
- [x] **ProjectSettingsDialog 2000 行装下所有设置页签** — 测试步骤、搜索排除、git 策略、角色/参数等页签实现全在一个文件 — 证据：`web/src/components/projects/ProjectSettingsDialog.tsx` — 建议：按页签拆到 `components/projects/settings/` — P2
      （2026-11-19 核对 dev `83fb75c` 已完成 · 页签拆到 `web/src/components/projects/settings/`，主文件剩约 400 行）

## 二、可提取成共用

- [x] **统一文本截断 `clip`** — 同一个 `s.length > n ? s.slice(0,n)+'…' : s` 写了 8 份、约 72 个调用点 — 证据：`shared/engine/index.ts:718`、`shared/handoff.ts:30`、`shared/dispatch.ts:84`、`ui-design/shared/design-analysis.ts:69`、`server/exec/runner.ts:473`、`web/src/lib/element-ref.ts:67`、`shared/summary/index.ts:164`、`shared/tasks/export.ts:903` — 建议：提取到 `text.ts`（放 shared）的 `clip(s, n, opts?)`，`clipDetail`/`clipTranscript`/`clipReport` 并进去 — P1
      （2026-10-27 已完成 · 提交 `99fb4a6d`；落地位置 `shared/text.ts`）
- [x] **统一剪贴板复制 `copyText`** — `navigator.clipboard` 共 23 处，其中 4 份独立函数、其余内联「writeText + toast」— 证据：`web/src/components/files/FileTree.tsx:88`（最完整，带 execCommand 兜底）、`web/src/components/tasks/Evolution.tsx:124`、`Worktrees.tsx:192`、`ToolDialog.tsx:25`，以及 12+ 处内联 — 建议：提取到 `copy-text.ts`（放 `web/src/lib/`，剪贴板 → textarea + execCommand 兜底 → 失败 toast）— P1
      （2026-10-27 已完成 · 提交 `99fb4a6d`）
- [x] **让服务端都走 `readJson`** — `store.ts` 已有带「损坏文件归档」的读法，但 20 处仍自己 `JSON.parse(await readFile(...))` — 证据：`server/store.ts:218`、`server/store.ts:242` 是已有实现；未复用的如 `server/models.ts:281`、`server/cli/config.ts:31`、`server/lang.ts:18`、`server/exec/orphans.ts:49`、`server/update/index.ts:42`、`server/accounts.ts:105` 等 — 建议：只把调用换成 `await readJson(file)`，让损坏文件也能归档到 `cache/broken` — P1
      （2026-10-27 已完成 · 提交 `99fb4a6d`）
- [x] **日期/时刻拼串 helper** — `padStart(2,'0')` 自定义 6 次，`YYYY-MM-DD` / `HH:mm` 手拼 8 处 — 证据：`shared/schedule/index.ts:159`、`shared/schedule/index.ts:219`、`shared/usage.ts:134`、`shared/tasks/export.ts:900`、`web/src/components/settings/UpdateSection.tsx:35`、`DataSection.tsx:123`、`CliLimits.tsx:84`、`ui-design/web/src/components/design/Versions.tsx:17`、`fields.tsx:205`、`shared/memory.ts:25`、`shared/memory-analysis.ts:197` — 建议：提取到 `datetime.ts`（放 shared）的 `pad2` / `ymd` / `hhmm`，`shared/summary/index.ts:142` 的 `dayKey` 并入同一口径 — P2
      （2026-10-27 已完成 · 提交 `99fb4a6d`；落地位置 `shared/datetime.ts`）
- [x] **空态片区 `<EmptyPanel>`** — 同一串空态 class 出现在 11 处 — 证据：`web/src/components/library/BundledDetail.tsx:198`、`SkillFiles.tsx:298`、`web/src/components/projects/caps/OwnBlock.tsx`、`ProjectCategoryList.tsx:39`、`web/src/components/projects/Lessons.tsx:653` 等 — 建议：提取一个空态组件（内容 + 可选操作按钮）— P2
      （2026-10-27 已完成 · 提交 `99fb4a6d`；落地位置 `web/src/components/ui/empty-panel.tsx`）

## 三、测试与工程效率

- [x] **每个子对话整份复制 node_modules** — 已改（2026-11-02 用户决定，覆盖原共用方案）：每个 worktree 创建 / 重建时把项目根的 `node_modules` 复制成自己的一份真实文件，不共用、不建链接；A 里改依赖不影响 B 和项目主目录，删除 worktree 时随目录一起删；每个 worktree 约 682MB / 首次 12–20 秒是明确接受的代价 — 证据：`server/exec/worktree.ts` 的 `ensureWorktreeDeps`、`server/exec/worktree.test.ts` / `worktree-merge.test.ts` 的「依赖各自一份」用例、`docs/lessons/worktree.md` — P0
- [x] **UI 检查墙钟被 task 分片卡住** — 总 128.8s 里 task 独占 128.8s（121 步、3908 行），并行再多也压不下去 — 证据：`ui-timings.json`、`wc -l scripts/ui/02-task.mjs` 计 3908 行 — 建议：拆成 `02-task` / `02b-subagent` / `02c-element-pick`；`scripts/ui-check.mjs:27` 按文件名自动收录，无需改入口 — P1
      （2026-10-27 已完成 · 提交 `21ef1ab7`；后续 `4eca2288` / `ee86feb9` 按实测再分片，`18466ce8` 把 4 个小题合成 `08-misc`，整轮降到约 60s）
- [x] **界面检查每步都截全页图 + 每步最多等 1s 动画** — `check()` 每调用一次就 `screenshot()` 全页落盘（task 分片 121 张）；`settle()` 用 `Promise.race` 上 1000ms 兜底 — 证据：`scripts/ui/harness.mjs:141`、`scripts/ui/harness.mjs:98` — 建议：成功步骤不截、只失败与里程碑截（或 jpeg q60），`settle` 兜底降到 300ms — P1
      （2026-10-27 已完成 · 提交 `21ef1ab7`；截图 68MB → 1.8MB，断言条数不变）
- [x] **单测并发口径没落进脚本** — `test:unit` 用默认并发，已知会让计时类用例抖；串行要 3–5 分钟。真正吃时间的只有 4 个文件：`server/exec/worktree.test.ts` 46s、`server/exec/pi-rpc.test.ts` 16s、`server/tasks/store.test.ts` 5s、`server/exec/process.test.ts` 4s — 证据：`package.json:22`（无 `--test-concurrency`）、`server/exec/pi-rpc.test.ts:463`、`server/tasks/store.test.ts:154` — 建议：拆 `test:unit:timing`（串行）与 `test:unit:rest`（并行），`test:unit` 顺序跑两者 — P1（已完成：`scripts/unit-tests.mjs` 收口清单，计时文件 5 个（含 `background` 的名额用例）串行、其余 215 个文件并发；保留日志实测单轮 timing 64.6s + rest 99.8s ≈ 2m44s（另一轮 63.8s + 97.0s ≈ 2m41s），从改动前的 5m23s 降下来；全量用例 1849 = 原 1844 + 新增 5 条 `mcpConfig` 用例）
- [x] **worktree.test.ts 每个用例重建一次 git 仓库** — 31 个用例都走 `project()`：新目录 + `git init` + `add` + `commit`，单文件 46s ≈ 1.5s/用例 — 证据：`server/exec/worktree.test.ts:76` — 建议：模块级建一次模板仓库，每例 `cpSync` 复制（含 `.git`）— P1（已完成：模块级模板仓库 + `cpSync` 连 `.git` 复制，31 个用例不变；同机单跑 66.5s → 53.8s。未达清单写的 ~25s：建库成本已降到每例约 10ms，剩下的耗时在 31 例各自的 `createWorktree` 和用例内 commit / merge / 等锁，不是建库）
- [x] **Pi 桥接扩展的超时常量写死在定义里，测试只能真等** — 两条用例按设计等满 4000ms 与 8000ms，合计约 12s 纯等待 — 证据：`server/exec/pi-rpc.test.ts:449`、`server/exec/pi-rpc.test.ts:514`，常量源头 `shared/clis/pi.json` 里的 `STEP_TIMEOUT_MS = 4000` / `STEP_ATTEMPTS = 2` — 建议：模板里支持 `{stepTimeout}` / `{attempts}` 占位符，测试注入 300ms 并按注入值断言，生产值仍从 `shared/clis/pi.json` 取 — P1（已完成：模板改 `{stepTimeout}` / `{attempts}`，生产值在 `shared/clis/pi.json` 的 `mcp.vars`；测试注入 300ms / 2 次，两处用例 8s→0.67s、4s→0.35s，文件 16.9s→4.6s）
- [x] **e2e 并发不设上限，且与界面检查在 CI 里同时跑** — 已改：默认上限 4（`AGENT_PANEL_E2E_CONCURRENCY` 可覆盖，日志打印并发数，现在按 CPU / 内存 / 分片数取小，见 `scripts/lib/concurrency.mjs`）；e2e 单 job 内默认最多 4 个分片；CI 里三个 job 本来就是各自独立的 runner，不需要串行 — 证据：`scripts/e2e.mjs`、`.github/workflows/ci.yml` — P1
- [ ] **`02b` 新块依赖「正好 5 个子对话」与前面留下的 localStorage 状态** — `scripts/ui/02b-subagent.mjs:902` 硬断言 `n !== 5`（「运行区列了 N 个子对话，应该和弹层一样是 5 个」），弹层条数 `:265` 的注释也写死「执行中 · 5 / 已完成 · 3」；改成「与弹层条数一致」会削弱断言强度，需要先找到等强的替代口径（例如按分组标题逐项对应）— 证据：`scripts/ui/02b-subagent.mjs:265`、`:902` — P2
- [ ] **界面检查高并发下的两条 flaky** — `10-toast.mjs`「关掉全部之后又冒出来 3 条」、`01-composer.mjs`「粘贴后输入框里没有出现会话卡片」；单跑均通过、默认并发全绿时偶发，属于时序断言而非功能错 — 证据：`scripts/ui/10-toast.mjs:130`、`:185`（存活 toast 计数）、`scripts/ui/01-composer.mjs:74`–`:93`（卡片 waitFor 后断言）— 建议：先查是 `waitFor` 超时偏短还是计数前未等队列 settle，再决定收紧等待还是拆步 — P2
- [x] **e2e `parent-tests` 分片全量并发下偶发失败** — `scripts/e2e/12-parent-tests.mjs` 在全量并发跑时偶发失败，报错落在 `dropRootOutput(kid3.id)` 那一步（`:139` 调用、`:86` 定义）：等 `worktree.state === 'active'` 超过 60 秒（`WAIT_CLI_ROUND_MS`）仍未成立，而同一个任务最终是 `done`，不是真的卡死 — 已排查：本机 23 次运行全部通过（单跑 3 次、全量 4 并发 1 次、4 份分片并排 12 次、13 分片全并发 2 次、CPU 满载 2 次）；已排除「超时预算不足」（正常路径下第一轮结束到第二轮进分支目录实测 220–271ms，60 秒有 200 倍余量）、「`git worktree add` 撞索引锁 / 并发建分支」（5 种定向压测 27–78ms 全成功）、「清扫误删」— 当时未定：`begin_edit` 没建出 active 分支，是「没被调用」还是「调用失败」——需要一次失败现场或原始报错才能区分 — 诊断缺口：`scripts/e2e/harness.mjs:332` 的 `waitTask` 超时时只报「任务 X 超时：状态」，不输出当时现场（`worktree` 实际值、最近的工具调用），下次真出现时不好定位；同文件 `waitFor` 已有 `describe` 支持（`scripts/e2e/harness.mjs:307`），`waitTask` 没接 — 建议：先给 `waitTask` 补 `describe`（打出 `worktree` / 最近工具调用 / 消息尾巴），出现一次失败现场后再判是「没被调用」还是「调用失败」 — P2
      （2026-10-27 已完成 · 提交 `bf822f25`：上面的「当时未定」已定——不是没调用、也不是调用失败，是等错了信号。`scripts/e2e/harness.mjs:332` 的 `waitTask` 只在 `status !== 'running'` 时判条件，而 `state === 'active'` 只在「第一轮结束、第二轮还没开始」那几十毫秒的窗口里伴随非 running 出现，60ms 轮询一旦错过，任务就一路跑到 `done`（`state` 已是 `merged`），条件永不成立——失败现场就是「等了 1m 0.1s、任务 done、state=merged、两条 `begin_edit` 都成功」。改法：`dropRootOutput` 不再等状态窗口，改成等两个单调事实（`worktree.path` 已写回任务 + `calls()` 里有 CLI 在该目录跑过），并把现场输出改由 `waitFor` 的 `describe` 提供（`worktree` 整个对象、最近 5 次 CLI 的 cwd、最近 3 条 `beginEdits`——新增 `edits()` 读分片级的 `.edit` 日志，每条附带「返回文本是否含本任务分支路径」的判定，因为 `.edit` 是分片共享的、会混进其它子对话的记录）— 证据：旧代码复现出上述失败现场；新代码连跑分片 12 五次（4.2–18.2s）与全量 e2e（70.0s）全过；「等待晚到 2 秒、任务已 merged」的定向实验 17.3s 通过）
- [ ] **e2e `04-subagents` 拆分以真正压低 wall** — 当前 e2e wall 由最慢单片决定，`04-subagents` 约 53.6s（交接实测，本轮未重测）— 证据：`scripts/e2e/04-subagents.mjs`、`scripts/e2e.mjs` 的分片汇总 — 建议：按「子对话派发 / 插话收尾 / 残留回归」再拆一片，注意各片共用的 fake-cli 输出目录要隔离 — P2
- [x] **单测「Pi 初始化超时预算」余量只有 1000ms** — `server/exec/pi-rpc.test.ts:486` 断言 `waited < budget + 1000`，负载高时容易误报（该文件其余超时已按 `vars` 注入缩短）— 证据：`server/exec/pi-rpc.test.ts:486` — 建议：把余量改成按 budget 的比例（如 1.5 倍）或改用轮询到状态出现再断 — P2
      （2026-11-19 核对 dev `83fb75c` 已完成 · 断言改成按预算的比例（`server/exec/pi-rpc.test.ts` 的 `waited < expected * 2`））
- [x] **`scripts/rules-check.mjs` 的编码检查会主动跳过前 8KB 含 NUL 的文件** — 第 4 条（CRLF / BOM）仍是 `if (buf.subarray(0, 8000).includes(0)) continue`，按「前 8 KB 有 0 字节就是二进制」跳过，文档里的裸 NUL 因此拦不住 — 证据：`scripts/rules-check.mjs:108` — P2
      （2026-10-27 已完成 · 提交 `84096b45`（实际改动 `edd7298d`）：新增独立的第 4b 条，按扩展名白名单（`.ts` / `.md` / `.json` / `.yml` 等，另加 `.editorconfig` / `.gitignore` 这类无扩展名文件）扫 `files`（`git ls-files --cached --others --exclude-standard`：受版本控制的 + 未被 .gitignore 排除的新文件，刚写进工作区、还没 `git add` 的也拦），报 `路径:行号`，同一行多个 NUL 只报一次；先用原生 `indexOf` 快速跳过，只有真含 NUL 的才顺序扫一遍算行号。第 4 条没改，仍按前 8 KB 判二进制资产——两者管的事不同：4 条判换行和 BOM，4b 判裸 NUL）
- [x] **界面检查「分片与 covers 登记对不上」只打印提示、不影响退出码** — `scripts/ui-check.mjs:80`–`:87` 发现差异只 `console.log('提示：…')`；分片清单已对齐（`scripts/ui/` 12 片、`covers.mjs` 12 项登记一致）— 证据：`scripts/ui-check.mjs:77`–`:87` — P2
      （2026-10-27 校正口径：只提示是**有意为之**，源码注释写明「加片和补映射可以分两次提交，别为了让检查通过先凑一行假映射」，不作为缺陷修；`ui-timings.json` 只是每次运行自己的快照（`shards` 数组），不是分片清单）

## 四、体验与功能缺口

- [x] **删除对话彻底不可恢复** — 右键删除/批量删除会连子对话、worktree、上传附件、聊天工作目录一起物理删掉，只有一句「找不回来」— 证据：`server/tasks/index.ts:5549`、`web/src/components/layout/Sidebar.tsx:937` — 建议：默认进「回收站」（保留 7 天），入口放设置页「数据」— P0
      （2026-10-27 已完成 · 提交 `53f7d6c8`；删除改为标记删除 + 7 天保留，支持恢复/永久删除/过期清理）
- [x] **对话搜索只搜标题和第一条要求** — 找「那次聊过某个方案」只能凭标题猜 — 证据：`web/src/components/layout/SidebarTasks.tsx:163`；服务端无对话内容搜索路由 — 建议：加 `GET /tasks/search?q=`（扫 messages，返回命中片段），扩展现有命令面板搜索 — P1
      （2026-10-27 已完成 · 提交 `53f7d6c8`；新增 `GET /tasks/search` 与 `shared/tasks/search.ts`）
- [x] **工作总结把时间窗口写死成「今天」** — 想要「昨天的」「本周的」得自己改系统时间 — 证据：`shared/summary/index.ts:2`、`shared/summary/index.ts:141`、`web/src/pages/SummaryPage.tsx:202` — 建议：窗口抽成 `SummaryRange`（今天/昨天/近 7 天/自定义），服务端筛选与页面文案同一口径 — P1
      （2026-10-27 已完成 · 提交 `bb9ede59`；`SummaryRange` 支持今天/昨天/近 7 天/自定义，服务端与页面同一口径）
- [x] **计划只能「单次 / 每天」** — 想要「每周一总结」「工作日早上跑测试」只能建 5 条每天的计划 — 证据：`shared/schedule/index.ts:12`、`web/src/pages/SchedulesPage.tsx:142` — 建议：repeat 扩成 `once | daily | weekly | workdays`，`nextRun` / `groupOf` / 徽标同步 — P1
      （2026-10-27 已完成 · 提交 `bb9ede59`；`repeat` 四档，`weekly` 支持多选星期）
- [x] **用量不能按项目/对话/角色拆** — 想知道「这个项目这周花了多少」「哪个子对话最贵」只能看按天汇总 — 证据：`shared/usage.ts:429`、`web/src/pages/SettingsPage.tsx:53` — 建议：`aggregateUsage` 加 `groupBy: 'project' | 'task'`，注意别出现第二个同名「费用」数字 — P1
      （2026-10-27 部分完成 · 提交 `bb9ede59`：已支持按项目/对话分组（`USAGE_GROUPS` 只有 time/project/task），**角色维度未做**，本条保持未勾）
      （2026-10-31 已完成 · 提交 `65a63cc4`；`shared/usage.ts` 的 `USAGE_GROUPS` 加了 `role`，按每一轮的 `agentId` 归桶，设置「用量统计」有「按角色」）
- [x] **没有跨项目的对话总览页** — 侧栏是「项目 → 对话」树、每项目默认 5 条，项目一多只能翻和搜 — 证据：`web/src/components/layout/Sidebar.tsx:103`、`web/src/components/layout/Sidebar.tsx:826` — 建议：加「对话」页（表格：项目/标题/状态/用时/token/最后活动，支持筛选与批量操作），复用现有 `matchTask` 与 `taskState` — P2
      （2026-10-31 已完成 · 提交 `65a63cc4`，`12946e17` 重新设计；页面在 `web/src/pages/OverviewPage.tsx`，分组逻辑在 `shared/overview.ts`）
- [x] **Chat 模式没有「导入任务」入口** — 导出的对话包只能在项目工作区导入 — 证据：`web/src/components/tasks/ProjectWorkspace.tsx:105`、`web/src/pages/ChatPage.tsx` — 建议：导入按钮提到通用工具栏，导入时 `projectId` 传空即落到聊天 — P2
      （2026-11-19 核对 dev `83fb75c` 已完成 · `web/src/pages/ChatPage.tsx` 有导入，`importTaskFile(f, '')` 落到聊天）
- [x] **设置页没有搜索** — 9 个分类、40 多个 Row，改「子对话默认也提问」这类项只能靠记忆翻 — 证据：`web/src/pages/SettingsPage.tsx:391`、`web/src/pages/SettingsPage.tsx:113` — 建议：分类导航顶部加过滤框，按 Row 的 title/desc 前端过滤并高亮命中分类 — P2
      （2026-10-31 已完成 · 提交 `3d86c17d`；`web/src/pages/SettingsPage.tsx` 按构建时生成的 `settingsIndex`（`scripts/lib/settings-index.mjs`）搜索各分类的设置项）
- [x] **计划错过 / 启动失败不发系统通知** — 面板没开时计划错过只在计划页留一条徽标 — 证据：`web/src/lib/notify.ts:26`、`server/schedules/schedules.ts:29` — 建议：启动时把「错过的计划」作为事件推给前端，复用同一套 notify — P2
      （2026-11-19 核对 dev `83fb75c` 已完成 · `web/src/lib/schedule-alerts.ts` 对错过、启动失败、上游没成功的计划发提醒，同一次只提醒一次）
- [x] **进程 / 内存清理入口太深** — 清残留进程要打开对话 → `ProcessMenu` → 勾选；内存曲线与 AI 分析在另一个弹窗 — 证据：`web/src/components/tasks/TaskView.tsx:51`、`MemoryChart.tsx:77` — 建议：设置页「系统」下加汇总入口，列出所有对话进程/内存，一键清理残留 — P2
      （2026-11-19 核对 dev `83fb75c` 已完成 · 设置里有残留进程（`web/src/components/settings/StaleProcesses.tsx`）和对话内存（`ChatMemorySection.tsx`）的汇总入口）
- [ ] **缩略图链路的三处尾巴** — ① `server/thumbnail.ts:72`–`:79` 只在 `catch` 里 `rm` 临时文件，进程被杀会留 `*.tmp`；② ~~极长宽比图片可能算成 0 高~~（2026-10-30 复核：不成立，`server/image.ts` 的 `resize` 已经取 `Math.max(1, …)`）；③ `serialize()`（`:37`–`:39`）把缓存命中一起排队，命中时也要等前面解码完 — 证据：`server/thumbnail.ts:37`、`:69`、`:72`–`:79` — 建议：临时文件用定期清扫、高度取 `max(1, …)`、命中缓存的判断提到队列外 — P2
- [ ] **上下文降级的预算计算与二次降级** — ① `clippedTranscript` 里 `clipTokens(text, room)`（`server/exec/runner.ts:497`）没扣 `who` 前缀（父对话前缀更长）和「中间省略 N 个字」标记本身；② `toolLine`（`:432`–`:446`）的「等 N 项」用的是原始剩余长度，把被 `seen` 去重跳过的重复项也算进去；③ 降级重入后 `resume` 已删，`chatResume: Boolean(chat && resume)`（`:2200`）为 false，裁剪后 **再** 撞上限时不会再降级（`contextFallbackKind` 只对 `chatResume` 返回 `restart`）— 证据：`server/exec/runner.ts:404`–`:410`、`:432`–`:446`、`:497`、`:2200`、`:2229`–`:2231` — 建议：预算扣除前缀与标记、`rest` 用已收条数算、把「已经降级过一次」作为独立状态传下去 — P2

## 五、原已在处理中的三项（已完成）

- [x] 测试策略：增量测试 + 父对话跑全量 — 已完成：测试步骤 scope 三档（always / changed / parent）与 `scripts/changed-tests.mjs` 增量定位见 `c0f5c2f2`；从直接映射升级成影响面分析（import 依赖图 + 反向闭包、高风险区强制全量）见 `c851d22f`
      （2026-10-27 已完成 · 提交 `c0f5c2f2`、`c851d22f`）
- [x] 计划模块重设计（含滞后约束、新内容同步计划、重建 vs 增量规则）— 已完成：状态机（failed/skipped、唯一 running、终态判定）、事件自动推进、滞后与新输入检测见 `57208ae6`
      （2026-10-27 已完成 · 提交 `57208ae6`）
- [x] 对话页加载优化 — 已完成：SSE 增量 patch、`/children` 按状态分档与 15s TTL、首屏分页 `?limit=50` / `?before=` 翻页、`GET /tasks` 的 ETag/304、子对话计数共享缓存见 `87b0a6bf`；字体拆分（思源黑体按需加载）见 `cabcd372`
      （2026-10-27 已完成 · 提交 `87b0a6bf`、`cabcd372`）
