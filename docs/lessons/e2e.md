---
paths: scripts/e2e/**, scripts/e2e.mjs, scripts/fake-cli/**, server/exec/worktree-test-kit.ts, server/exec/process.ts, server/exec/proc-stats.ts, server/vcs/run.ts
---

# 端到端测试和假 CLI

## 假 CLI 与 e2e 分片：场景写进分片，资源和合并走 harness

- 规则：场景放 `scripts/e2e/NN-*.mjs`、每片调一次 `runShard()`；临时目录、端口、服务、看门狗在 `harness.mjs` 的 `setupBase()`，服务用 `onExit()` 登记，分片间不能有依赖。
- 规则：合并分支用 `mergeTask()`（每次尝试前清、被挡住会重试），别手工 `rmSync` 假 CLI 写的 `<kind>-output.txt`；负向用例（期望 409）拿原始错误。加触发词前先 `grep "includes('" scripts/fake-cli/fake-cli.mjs` 查会包含它的旧词（`SLOW`、`FAIL` 匹配整段输入）。
- 规则：改了交给 CLI 的方式（参数、文件、只发增量）同一提交改假 CLI 的读法和 e2e 断言；触发词不能依赖会被增量省掉的规则段落。
- 起因：`BG_SLOW` 命中 `SLOW`（7a875fe）；角色改走 `--append-system-prompt-file` 后假 CLI 认不出评审，3 片红（fc1c744）。
- 规则：用例发给对话的触发词（`FINISH_CHILD:` 这类）假 CLI 要在本轮 input 和插话（`takeSteer`）两条路上都认：对话正被子对话的上报、后台命令结果叫起来时，用户消息会插进这一轮，真的 CLI 会处理，只认 input 的假 CLI 就永远不动。复现办法是直接 `node scripts/e2e/<分片>.mjs`（不经总入口时序不同，更容易撞上）。
- 起因：出包 CI 在「计划没做完时父对话收尾仍被拦」等 finish_child 超时（286465b），PR 上的检查是过的。
- 防线：`test:e2e`（看门狗）、`outputs.test.mjs`。

## 跑 e2e / 单测前清掉继承的环境变量

- 规则：别嵌套跑 `claude`；`ANTHROPIC_BASE_URL` 用 `env -u` 去掉；`AGENT_PANEL_TRAY`、`AGENT_PANEL_SUPERVISED` 会传下去，起服务验证时置空；`rules-check.mjs` 指定仓库用 `env GIT_DIR=… node …` 前置形式，测试自建仓库的 git 子进程要清掉 `GIT_*` 一类变量；WSL 里 `node_modules` 平台不匹配时重装。
- 起因：`ANTHROPIC_BASE_URL` 混进断言；WSL 里 export 后 `git init` 写坏主仓库 `core.worktree`（`fatal: Invalid path '/mnt'`）。
- 防线：`rules-check.mjs` 第 9 条；人工。

## 等状态用 waitFor，不用固定 sleep 或进程存活窗口

- 规则：用 `runShard` 的 `waitFor` 等状态和假 CLI 写的记录文件（状态位早于记录写入，读早了是空），一次性断言带 `label`；跨轮次等待的超时收敛成文件顶部常量（`WAIT_CLI_ROUND_MS = 60000`）。等对话空闲不能只看一阵没跑（子对话 `submit_merge` 会叫起父对话）；判节点并发用 `step.startedAt/endedAt`。否定式断言要临时去掉修复接线跑一遍。
- 起因：原脚本 54 处固定 `sleep(800)`；「切到后台不回收」第一版用 `SLOW`，旧实现没有 waiter 也通过。
- 防线：`test:e2e`；对照开关在 `docs/modules/scripts/README.md`。

## 数「启动了几个 CLI 进程」按对话自己的日志，不按假 CLI 日志的时间窗口

- 规则：断言某个对话启动了几个进程时，用面板给这个对话记的 `[CLI 进程启动] pid=`（`GET /tasks/:id/lifecycle` 的日志），不要拿假 CLI 日志「这段时间新增的 pid」：假 CLI 的日志不分对话，前面几步的对话可能正好被收尾自检、计划推进拉起来。面板记的 pid 是启动脚本那一层，和假 CLI 自己写的 `process.pid` 对不上，要看输入就按这次发的那句话去假 CLI 日志里找。触发词还要避开已有的宽词（`HANG` 会匹配 `HELPER_HANG_ONCE`）。
- 起因：ADR 0041 加了收尾自检（ea58e52c）后，`07-local`「回来发消息复用同一个 CLI」在 CI 和本机时好时坏（2 !== 1，多出来的是上一步对话的「（收尾自检）」进程）。
- 防线：`scripts/e2e/07-local.mjs` 的 `taskPidsOf`。

## 新用例别让父对话的 input 带上场景标记；改动后分片失败先和改动前对照，不当成偶发

- 规则：假 CLI 按 input 里的场景标记（`COMMIT`、`SUBMIT_MERGE`、`REVIEW_BLOCK`……）行动，父对话的 input 里列着子对话标题，标题带标记时父对话也会照着在项目目录里提交、写文件。新加的父子用例单开一个父对话，子对话的标题（取 prompt 开头）不带标记；不要为了绕开父对话那一轮的崩溃去改假 CLI 的行为——崩溃原本挡住了后面的场景动作，改掉它会让父对话在共用目录里留下改动，污染后面的用例。改动之后某个分片失败（哪怕重跑过了），先在改动前的提交上用同样的方式（全量并行）跑一次对照，对照通过就是这次改出来的，不按偶发放过。
- 起因：20b671c 给 04-subagents 加用例时把假 CLI 的 COMMIT 改成「没东西可提交就跳过」，父对话继续往下按 SUBMIT_MERGE 在项目目录写文件，CI 上「共用目录的子对话也过评审门禁」连续失败；本机第一次全量时就失败过，被当成偶发。
- 防线：04-subagents「父对话收到收尾请求却没合回」单开父对话；CI 全量 e2e。

## 假 CLI 启动时读一次 MCP 配置，按钩子地址认自己那一项

- 规则：假 CLI 连面板工具走 `panelMcpUrl()`（启动时记下，有 `AGENT_PANEL_HOOK_URL` 就按它认），别在一轮中途再读 `.mcp.json`：同目录里别的对话收尾、新加条目会让「最后一项」不是自己的。等状态的 waitFor 带 `describe`。
- 起因：出包 CI `07-local`「预热完停在等下一句」偶发超时（PR #227），dev 上同一提交是过的。
- 防线：`fake-cli.mjs` 的 `panelMcpUrl`。

## 假 CLI 跨轮次的标记写在这次测试自己的日志旁边，不写系统临时目录

- 规则：要跨轮次记一笔时用 `fake-cli.mjs` 的 `markFile(名字)`，它跟着测试目录一起清。本机一直过、云端每次都不过时，先换一个空的 `TMPDIR` 跑一遍（`TMPDIR=<空目录> npm run test:e2e -- 04 --no-retry`）。写文件的场景要断言「真的改了文件」：前面的用例合回过同名同内容的文件时，再写一遍等于没改。
- 起因：2026-12-23 `04-subagents`「共用目录也过评审门禁」云端连着两次不过、本机一直过。标记按项目目录名区分，而测试项目都叫 `project`，本机临时目录里留着上一次的「故意漏写评审」标记，走了另一条也会被拦的路；真正要测的那条其实没拦住（见 [child-wrapup.md](child-wrapup.md) 的「收口前」一条）。

## 契约、钩子定义、起进程这几条链上的文件不 import 带 JSON 的模块

- 规则：e2e 17 用纯 node 加载 `shared/api-contract/` 的探查，链上的文件（`shared/hooks/defs.ts` 这类）只要有一个 import 了会连带 `import x from './*.json'` 的模块（`shared/models/catalog.ts`、`shared/clis.ts`），整个分片就报 `ERR_IMPORT_ATTRIBUTE_MISSING`。要用里面的常量（档位名之类）就在自己文件里写一份、挪进不带依赖的小文件（`server/secrets/patterns.ts` 这种）或只 `import type`；改了契约链上的 import 后本地跑一次 `node scripts/e2e.mjs 17-contracts`。
- 规则：P4 的分片（`21-p4`、`22-p4-turns`、`23-p4-review`、`25-outside-guards`）同样用纯 node 加载 `server/vcs/fixtures/real-p4.ts`，一路连到 `server/vcs/run.ts` → `server/exec/process.ts` → `proc-stats.ts`。改了这几个文件的 import 后跑一次 `node scripts/e2e.mjs 21-p4`：没装 p4d 只会跳过，但加载不了照样报错。
- 起因：6cca237 让 `hooks/defs.ts` → `models/support.ts` → `models/catalog.ts`（带 catalog.json），dev 的 contracts 分片挂了，包 B 的线程发现的；66a4d6740 让 `proc-stats.ts` 遮命令行里的令牌，经 `hooks/validate.ts` 连到 `shared/clis.ts`，三个 P4 分片都加载不了，合并前评审跑真 P4 时发现的。
- 防线：`scripts/e2e/17-contracts.mjs`、`scripts/e2e/21-p4.mjs`。

## 断言某一轮的调用按内容找，不取最后一条；后台装的东西等到出现

- 规则：要看「这一轮在哪个目录、带了什么参数」时用 `calls().find(…)` 按这一轮独有的内容找，不用 `calls().at(-1)`：假 CLI 一轮只要 80 毫秒，这一轮结束后被叫起来的父对话、后台的提炼会紧跟着再记一条。只有上一句刚 `await` 完一轮、之后没有任何东西会自己起 CLI 的地方才能取最后一条。
- 规则：找子对话的那一轮，用 `input.startsWith('## 用户这次的消息\n原话')` 认，不只看 `includes('原话')`：用户在子对话里说的话也会写进父对话的计划（「还在等它：你直接交代了新要求：……」）和汇报信，父对话同时被叫起来时它那条也命中，谁先落下看机器。
- 规则：内置角色、内置工作流在服务开始接请求之后才在后台装（`ensureProjectWorkflows`），用例要用它们时 `waitFor` 到出现，不在 `setupBase()` 之后直接断言「已经装好」。
- 起因：dev 的 CI 连着两次红，一次 `04-subagents`「这一轮在重建后的目录里执行」，一次 `13-forward-doc`「内置『文档』角色在启动时已经装好」，本机单跑都过（702d0de、98c794f 两次检查）。
- 起因（第二次）：同一句断言在 36b7d07 的检查里首跑、重跑都没过，命中的是父对话那条；那个提交没碰这块代码。
- 防线：`test:e2e`。
