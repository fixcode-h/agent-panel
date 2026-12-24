# scripts：端到端测试、界面检查、出包和检查脚本

- 状态：documented
- 职责：端到端测试、界面检查、出包、规则检查和漏翻检查、教训检索、Windows 托盘
- 源码：`scripts/`
- 入口：`scripts/e2e.mjs`、`scripts/ui-check.mjs`、`scripts/package.mjs`、`scripts/rules-check.mjs`
- 关键词：出包、规则检查、漏翻检查、教训检索、托盘、发布说明
- 更新：2026-12-23

## 职责

- 端到端测试：`scripts/e2e.mjs` 并行跑 `scripts/e2e/` 下的分片，每个分片自己的临时数据目录、假 CLI 日志、端口和服务，默认最多同时跑 4 个（`AGENT_PANEL_E2E_CONCURRENCY` 可覆盖）；共享环境在 `scripts/e2e/harness.mjs`，启动服务走 `scripts/e2e/spawn-server.mjs`（服务自己 `listen(0)` 报回实际端口、`/health` 回显分片唯一的 instance，端口被残留进程或并行分片占着时明确失败）。服务启动后在 stdout 打一行 `AGENT_PANEL_PORT <实际端口>`，是给测试和脚本解析用的，托盘程序只看 `AGENT_PANEL_READY` / `OPEN` / `FOCUS` / `UPDATE`。
- 模拟 CLI：`scripts/fake-cli/fake-cli.mjs` 按场景输出各 CLI 的结构化事件（含 RPC 多轮），`fake-npm.mjs` 模拟安装 / 卸载。
  - 改文件：平时假 CLI 顺手写一个 `<kind>-output.txt`，不经过钩子。要测「改文件前后的钩子」时用 `EDITS(<清单文件>)`（`scripts/fake-cli/edits.mjs`，Claude Code 和 Codex）：照真的 CLI 先问钩子、被拦就不动手、只读的写不动，结果和钩子补的话记进 `${FAKE_CLI_LOG}.did`；`FAKE_NO_OUTPUT_FILE=1` 关掉顺手写的那个文件。
  - 插话契约：假 CLI 收到插话（Codex 和 Command Code 的 `turn/steer`、Pi 的 `steer`、Claude Code 执行中写进来的 user 消息）时，不能只记进 `steered` 就完事，要像真 CLI 一样当场把插话里的【收尾请求】办掉：`takeSteer()` 先用 `wrapRequestIds(text)`（`scripts/fake-cli/wrap-request.mjs`）按 id 去重取出子对话 id，逐个 `panelCall('finish_child', { id })`，结果追加到 `${FAKE_CLI_LOG}.finish`（带 `via: 'steer'`，本轮 input 那条路写 `via: 'input'`，用例据此分清哪条路办的）；`tookWrap` 按**轮**去重（每处开始新一轮时 `tookWrap.clear()`，因为保活的进程会接着跑很多轮，按进程记的话子对话被退回后第二次请收尾会被静默跳过），原 input 和插话都带同一个请求时只合一次。原因：父对话正在跑一轮时，子对话的 `submit_merge` 经 `server/tasks/child-messages.ts` 的 `noteParent → steerTask` 以插话进入那一轮，不会再另开一轮；假 CLI 只 push 不处理的话 `finish_child` 永远不会被调用，子对话一直停在收尾请求待处理，e2e 里等 `resolved && worktree.state === 'merged'` 的步骤只能等到超时（并行分片时父对话常被前一个子对话的上报叫起，必现）。这是测试替身失真（真 CLI 收到插话会照做），不是产品 bug，别用调大超时绕过。用例要这条路径时给父对话发 `HOLD_STEER`：这一轮一直挂到真的收到带【收尾请求】的插话才收尾（别的插话，比如子对话状态上报先到，不算数，不然这一轮会被提前放掉；兜底上限 60 秒，和用例等合回的时间对齐），不靠 `SLOW` 那段固定时长（那个窗口常被子对话开分支、派评审的链路超过，收尾请求会退化成普通新一轮 input，让用例假通过）。`HOLD_STEER` 等待期间必须一直有输出（用 thinking 事件模拟，间隔 1 秒）：面板按「交出消息后多久没有任何输出」判卡住（`AGENT_PANEL_NO_RESPONSE_MS`，e2e 里 2 秒），静默等会被判成卡住，之后来的消息改走 `restartStalled` 停掉这一轮重开，收尾请求就不再是插话了。
- 界面检查：`scripts/ui-check.mjs` 先构建一次正式版前端，每个分片起自己的真服务端（假 CLI、临时数据目录，`scripts/ui/harness.mjs` 的 `runRealShard`），用 Playwright 检查报错和横向滚动；预置数据在 `scripts/ui/seed/`（`load.mjs` 的 `seedDemo` / `patchData`，要活进程的场景用 `live.mjs`），截图到 `ui-shots/`；分片在 `scripts/ui/`，每个分片覆盖的源码前缀表在 `scripts/ui/covers.mjs`（新增分片时同步，没登记 `npm run lint` 会失败）。分片名可以是 `02` 也可以是 `02b`、`02c`（同一个主题拆成几片），总入口按 `^\d+[a-z]?-` 收录；任务页的三个分片（`02-task` 核心对话页 / `02b-subagent` 子对话与运行视图 / `02c-element-pick` 抓取、计划、进程与询问）共用 `scripts/ui/task-page.mjs` 的开场与常用操作，三片各自 `openCartTask` 重建前置状态、互不依赖，`covers.mjs` 里三片登记同一批任务页源码（改一个任务页组件三片都跑，宁多跑不漏跑）。截图默认只拍分片第一步和出错的步骤（`SHOTS=all` 或总入口 `--verbose` 才每步都拍），格式 jpeg（`harness.mjs` 的 `SHOT_TYPE` / `SHOT_QUALITY`），所以全量跑只有几十张而不是每步一张；`settle()` 等有限动画的兜底是 300ms。前端由总入口每次自己构建（`scripts/lib/real-site.mjs` 的 `buildFrontend`，构建到系统临时目录），不会拿旧产物跑出假结果。
- 出包：`scripts/package.mjs` 把正式版前端和单文件服务端放进 `release/`，并检查包里没有插件仓库的代码；Windows 托盘程序在 `scripts/tray/`（`AgentPanel.cs` 是界面，服务退出后拉起、重启还是弹窗由不碰界面的 `ExitPolicy.cs` 决定，自测在 `test/`；都用 .NET Framework 自带的 csc 编译，只能写 C# 5 语法），服务安装脚本在 `scripts/service/`。
- 发布：`scripts/release-publish.mjs` 负责 `.github/workflows/release.yml` 里「发布到 Releases」这一步：创建 GitHub Release、上传 5 个产物、标 `--latest`，并对瞬时失败重试（HTTP 5xx、超时、连接层错误，gh（Go）侧的 `no such host` / `context deadline exceeded` 这类网络、超时文本也算瞬时错误，退避 5s / 15s / 30s，最多 4 次尝试；4xx 不重试、直接失败并保留原始报错）。每次重试前先 `gh release view` 确认上一次是不是其实已经建成（504 是服务端超时，资源可能已创建）：已存在且产物齐全按成功处理并在日志写明，缺产物用 `gh release upload --clobber` 补齐（按资产名和字节数比对，同名但大小不对也算缺），查询本身撞 5xx 时不会冒然创建。起因和完整规则见脚本开头的注释。
- 什么时候出包：`scripts/release-due.mjs`，`release.yml` 第一步调用。每天早上定时一次（北京时间 7:37，主干有新提交才出）；合并主干默认不出，合并说明里写 `[立即发]` 或在 Actions 页手动运行「出包」才马上出（用户 2026-12-23）。GitHub 的定时会晚到、也会整次丢掉（2026-12-24 第一次就没触发），所以另有 8:07、8:47 两个备用的点（早上出过就跳过）；都没跑时，过了 9:07 的合并主干会顺带补出来，不用标立即发；漏没漏看 7:37 那一刻主干停在哪个提交、上一版里有没有它，之后又合过几次也认得出。排到出包时再核对一遍（`--again`）：最新正式版里已经有这个提交就不出第二版，手动运行的照出。
- 出包前要不要再检查：`scripts/release-reuse-check.mjs`，确定要出包后 `release.yml` 调用。合并提交的内容（git tree）和合进来的提交完全一样、那个提交推到 `dev` 时的「检查」已经通过，才跳过检查直接出包；托盘程序用那次的产物，那次没编过就只补编托盘。查不到、接口出错、直接推主干都照常完整检查。
- 检查：`scripts/rules-check.mjs`（CLI 名字分支、文档路径、教训分片格式、换行和编码等）、`scripts/i18n-check.mjs`（漏翻）、`scripts/lessons.mjs`（按改动文件列教训：默认一条一行，全文按编号看）、`scripts/knowledge-replay.mjs`（拿数据目录里的历史对话回放教训、经验的推送规则，只读，见 [shared 模块](../shared/README.md)）、`scripts/command-replay.mjs`（拿本机的真实命令回放授权判断，见下面「回归验证」）、`scripts/release-notes.mjs`（整理更新说明）。
- 代码结构只许变好：`scripts/structure-check.mjs` 量函数长度、平铺目录的新文件、`TaskData` 字段数、`z.preprocess`、`orch-mcp.ts` 里的内联工具、`Orchestra` / `EngineHost` 和 `shared/host/` 里各个小接口的成员数、直接调 git、把整份任务交给 `store.update` 写回（`taskWrites`）、模块顶层状态、组件读对话运行时字段、`setInterval`，和 `scripts/structure-caps.json` 的基线比；`scripts/rules-check.mjs` 第 21 条调用它。TypeScript 7 没有 JS 版的编译器接口，函数靠 `scripts/lib/code-scan.mjs` 先遮掉字符串、注释、正则再配括号来找。规则见 `docs/lessons/structure.md`。
- 模块文档一致性：`scripts/lib/doc-modules.mjs` 解析 `docs/MODULE-MAP.md` 的模块表，检查模块表与 `docs/modules/*` 双向对得上（缺文档、模块删了还留目录）；`scripts/rules-check.mjs` 调用它，用例在 `scripts/doc-modules.test.mjs`。
- 真 CLI 核对（`npm run test:real-cli`，`scripts/real-cli/check.mjs`）：用真的 Claude Code / Codex 接本地假接口（`echo-model.mjs`，不登录、不花钱、用户目录是临时的、只带 PATH），核对面板做决定时依据的上游事实。`facts.mjs` 一条一条核对：面板的参数下交给模型的自带工具有哪些、有没有待办工具、该关的技能和子 Agent 关不关得掉、到多少 token 压缩、中途换模型后历史还在不在、改文件的工具动手之前钩子到没到（每轮改动的留底靠它）、CLI 内置的模型在不在模型目录里、挂载后在面板外起它拿到什么（`mount-facts.mjs`）、面板的工具在外面列不列得出、确认窗口怎么弹（`outside-facts.mjs`，在 tmux 里开真界面按键，写法在 `tui.mjs`；没有 tmux 时那几条跳过）、自动保护的钩子在真 CLI 里触不触发、要不要先信任（`guard-facts.mjs`）；`system-prompt-resume.mjs` 核对改了角色后旧对话拿到的是新规则、没改时系统提示词逐字节相同（这个还支持 Pi）。每条不成立时写清哪条变了、现在什么样、面板里改哪里，最后出一张表。本机没装或不想动本机装的，加 `-- --install pinned`（`versions.json` 里核对过的版本）或 `latest`，装到临时目录。共用的起服务、发消息、读请求在 `harness.mjs`，新的核对往 `facts.mjs` 里那个 CLI 的 `facts` 里加，不另写假接口。
- 真 CLI 核对在 CI 里是单独的 `.github/workflows/real-cli.yml`：推 `dev` 改到 CLI 定义、启动参数、挂载、对外工具（`server/external/`）、`scripts/real-cli/` 时用核对过的版本跑，没过只写进运行页摘要和注解、不标红（标红会挂到 `dev` → `main` 的 PR 上挡住不相干的合并）；每天北京时间 5:23 用最新版跑主干，没过标红。都不是必过检查，不影响出包。每天那次红了：按表里写的地方改，改完把 `versions.json` 升到那个版本。
- 真 P4 测试（`npm run test:p4`，`scripts/p4/check.mjs`）：在临时目录起真的 p4d，跑 `server/vcs/real-p4.test.ts`、`fake-p4.test.ts`、`server/turn/keep/keep-p4.test.ts`、`since-p4.test.ts`、`server/exec/review-kept.test.ts`、`server/external/hook/hook-p4.test.ts`、`server/mounts/project-guide-p4.test.ts` 和端到端分片 `21-p4`、`22-p4-turns`、`23-p4-review`、`25-outside-guards`；`--install` 从 Perforce 官方站点下程序（核对 SHA256），`--record` 重录单测用的应答。退出码 1 是测试没过，3 是没有 p4d 或下载不成。CI 里是单独的 `.github/workflows/real-p4.yml`：推 `dev` 改到 P4 相关代码时跑（下载不成不标红，只写明没测），每天北京时间 5:41 跑主干。写法见 [vcs 模块](../vcs/README.md)「用真的 P4 测」。
- 真实模型评测：`eval.mjs`（`npm run eval:real`）是真实 API 评测集：6 个固定任务（`eval-tasks.mjs`：改函数、修必现 Bug、父对话拆两个子对话、带评审的改动、需求含糊先问、只读问答）各在一份全新的样例仓库上跑，评测替用户放行权限、回答提问，结果按仓库里的文件和测试判对错，数字用总览「流程」视图同一个口径（`shared/agents/stats.ts`）记推进、交代结束、评审退回、合回失败、等你时长、token 和耗时，写进 `.tmp/eval/*.json`；改内置角色、回合规则、钩子文案前后各跑一次，`--compare 前.json 后.json` 对比。不进 CI。接口用 `EVAL_BASE_URL` / `EVAL_API_KEY` / `EVAL_MODEL` 经面板设置交给 CLI；不给时 CLI 用它自己能找到的账号——云端容器里那就是会话自己的额度（2026-11-11 实测冒烟时就这样跑通了一题），要实跑先给接口。

## 入口

- `npm run test:unit`：单测，`scripts/unit-tests.mjs` 把全部文件一批并发跑（核数 × 1.5，文件多半在等定时器和子进程，比 node 默认的「核数 - 1」快约三成；`AGENT_PANEL_UNIT_CONCURRENCY` 可改），不再单独串行跑计时文件；`scripts/unit-tests.mjs --files a.test.ts,b.test.ts` 只跑指定文件（不认识的路径直接失败）。
- `npm run test:e2e`：端到端；只跑某几个分片 `npm run test:e2e -- 03 07`。
- `node scripts/ui-check.mjs`：界面检查（自己构建前端）；只跑部分分片加筛选参数，例如 `node scripts/ui-check.mjs 08-misc`。
- `node scripts/changed-tests.mjs --since <任务基线>`：改动 → **影响面** → 要跑的单测文件和界面检查分片（按 import 依赖图求反向闭包，含间接依赖；高风险区、影响面过宽、依赖图算不出来时直接建议全量并说明理由）。子对话只跑增量，全量交给父对话；定位规则在 `scripts/lib/import-graph.mjs` + `scripts/lib/changed-tests.mjs` 并有单测，见 [ADR 0020](../../adr/0020-test-scope-and-incremental-tests.md)。`npm run test:affected` = 同一个脚本加 `--run`，按结论直接跑单测。
- `npm run lint`：oxlint、Prettier 格式检查、规则检查。
- `npm run package`：出包。
- `node scripts/release-publish.mjs <版本号> --target <sha> --notes-file <路径> --asset <文件> [--asset <文件> ...]`：发布 GitHub Release（版本号可带 `v` 前缀），由 `release.yml` 在出包后调用，一般不用手动跑。

## 依赖

Playwright（界面检查）、esbuild（出包）、Node.js 22+。端到端测试需要 macOS / Linux；Windows 上用 `npm run test:e2e:wsl`。

## 回归验证

- 改了端到端：`npm run test:e2e`（CI 里跑同样的命令）。
- 判「节点并发 / 先后」用引擎记的节点时间，不看假 CLI 进程的 `start` / `end`：`step.startedAt` 在 `shared/engine/index.ts` 的 `runNodeSingle` 里 spawn **之前**记、`step.endedAt` 在节点结束时记，合起来是「节点执行窗口」（`runFlow` 同一阶段顺序 `for (const n of ready())` 塞进 `running` 再 `Promise.race`，两个节点的 `startedAt` 落在同一毫秒附近）；假 CLI 的 `start` 是 node 进程起来写日志的时刻、`end` 是进程退出时刻，那是「进程存活窗口」。CI 上多个分片并行时（默认最多同时 4 个），同一阶段第二个节点的进程可能晚到第一个 exit 之后才写日志，两个进程窗口就不重叠了，但引擎确实并发调度了（`02-workflow.mjs` 的「同一阶段的两个节点应该同时运行」以前会因此假失败）。反过来，真串行时下游的 `startedAt` 会晚于上游的 `endedAt`，节点时间照样能拦住。断言失败时消息里同时打印两种窗口，一眼能看出是调度真串行还是进程启动慢。验证这类改动用对照实验：`FAKE_STARTUP_DELAY_MS` / `FAKE_STARTUP_DELAY_MATCH`（`fake-cli.mjs`，默认关）只拖慢匹配节点的进程启动，旧断言必须失败、新断言必须通过。
- 读假 CLI 写在 `FAKE_CLI_LOG + '.xxx'` 里的调用记录用 `scripts/e2e/read-log.mjs` 的 `readLog`：它会丢掉末尾正在追加写、还没写完的那一行（否则 `JSON.parse` 抛 `Unterminated string`，整个分片失败在和断言无关的地方），中间行损坏仍然报错，用例在 `read-log.test.mjs`。丢掉的那行写完后正好排在原位置，所以「先读 length 当基线再 slice」的写法不会错位。
- 要断言 `resolved` / `worktree.state === 'merged'` 这类状态位对应的假 CLI 记录（`.finish`、`.hold`）前，先确认记录已经落盘：状态位是服务端在 `finish_child` 返回时就置位的，而记录是假 CLI 等到 HTTP 响应回来后才追加写，两者之间有窗口（CI 负载下更大）。用 `waitFor` 等记录本身出现，等不到再失败并打印全部条目（`04-subagents.mjs` 的「父对话正在跑一轮时子对话请收尾」曾因此假失败）。对照实验用 `FAKE_FINISH_LOG_DELAY_MS`（默认 0）把落盘拖后，旧写法必须失败、新写法必须通过。
- 要测「停止」的用例，先 `waitFor` 到假 CLI 真的跑起来了再 `stop`（`03-chat.mjs` 的停止、`07-local.mjs` 的重命名）：建完任务立刻 stop，那一轮（`FAKE_TURN_MS` 默认 150ms）可能已经跑完、任务已是 `done`，stop 成了 no-op，断言 `stopped` 会假失败。
- 断言时间字段（`updatedAt` 这类每次落盘由 `new Date()` 现取的值）不要用 `assert.equal` 比字符串：两次落盘路径各自取时间，分片并行、负载高时会差 1~2ms（`07-local.mjs` 的「预热退出不改列表时间」实测正常 0ms、曾出现过 1ms）。改成比时间差在容差内，容差取「毫秒抖动拦不住、真实变化跑不掉」的量级：`07-local.mjs` 用 `UPDATED_AT_TOLERANCE_MS = 200`，因为真出错时列表时间会晚至少一个 presence 宽限期（e2e 里 `AGENT_PANEL_PRESENCE_GRACE_MS=1200`）。反向验证：把比较用的基准时间人为改早 2 秒，断言必须报错（`AssertionError: 预热退出不改列表时间（差了 2000ms，容差 200ms）`）。反过来，比「字段有没有被重写回原值」的地方（`turnDoneAt`、`checkedAt`）不涉及重新取时间，仍然用 `assert.equal`。
- 改了假 CLI 的插话或收尾处理（`fake-cli.mjs` 的 `takeSteer()`、`wrapRequestIds()`）：`npm run test:e2e -- 04`，其中「父对话正在跑一轮时子对话请收尾：收尾请求以插话进来，父对话照样合回」一步专门覆盖插话里带【收尾请求】的路径：给父对话发 `HOLD_STEER` 让它真的一直跑到插话进来，断言子对话在 60s 内 `resolved && worktree.state === 'merged'`、`.finish` 里那条记录 `via === 'steer'`（只写 `via: 'input'` 就说明收尾请求退化成普通新一轮，插话路径没被覆盖）、`.hold` 记了 `held: true`（那一轮真的等到插话，不是静默被当成卡住）。把 `takeSteer()` 里处理收尾请求的部分去掉，这一步会以 `超时：done` 失败。
- 改了界面检查：`node scripts/ui-check.mjs <分片>`，看 `ui-shots/` 里的截图。
- 改了检查脚本：`npm run lint`；改了出包：`node scripts/package.mjs 0.0.0 --no-archive` 试跑一次。
- 改了命令授权规则、命令守卫：`npx tsx --test server/grants/replay.test.ts`，样本 `server/grants/replay-shapes.txt` 里一百多条编出来的命令，每条标着该弹卡、退回、只读还是放行。再拿本机的真实命令跑一次 `node scripts/command-replay.mjs`（默认读面板的数据目录，也可以给放导出对话的目录）：输出会弹卡的占多少、为什么弹，和上一次比哪些命令结论变了、多了哪些写法；结果只写在本机的 `.tmp/`。样本里只放编的命令，真实的目录、P4 仓库和工作区名由 `scripts/secret-check.mjs` 的 `SAMPLE_RULES` 拦。
- 改了 CLI 定义、启动参数，或者升级了 CLI：`npm run test:real-cli`（两个 CLI 一起三分钟左右，不花钱）；只看一个加 `-- codex`。
- 改了发布逻辑：`npx tsx --test scripts/release-publish.test.mjs`（`npm run test:unit` 也会收集 `scripts/**/*.test.mjs`）。单测用假的 `exec` / `sleep` 覆盖 504→重试成功、4xx→不重试、已存在但缺产物→补齐、重试耗尽、查询撞 5xx 这几条路径。

## 待确认

- 出包和托盘程序的完整验证在 CI 的 Windows job 里（见 `.github/workflows/ci.yml`），本机无法完整复现（待确认）。
