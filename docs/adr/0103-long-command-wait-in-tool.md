# ADR 0103：长命令面板跑、Agent 在工具里等到结果

状态：已接受（2026-12-11 用户看过设计稿后定「按推荐的来」，分期实施） · 2026-12-11

- 影响范围：`shared/jobs/inline-wait.ts`、`shared/host/inline-jobs.ts`、`server/tasks/job-inline.ts`、`server/exec/wait-interrupt.ts`、`server/panel-tools/background-tools.ts`（`run_background`、`check_background`）、`server/panel-tools/build.ts`（`request_build`）、`shared/orchestra/capability-tools.ts`、`shared/command-scope.ts`（整套测试的写法）、`shared/turn-rules.ts`
- 关系：改写 ADR 0067 第 5 节「一分钟内能等到的在工具里等到再返回」——不再限一分钟；后台命令的用途和分流沿用「后台命令重新设计」（2026-11-12）
- 设计稿：项目文件 `designs/长命令和等结果-设计稿.md`

## 背景

2026-12-11 一份实跑导出里，等结果时空转约 12 轮（交出命令后写过程话结束一轮、被结果叫醒、中间 check_background / read_messages 反复查），按平均二十多万上下文估约 250 万 token。讨论里发现「走后台」把两件不相干的事绑在了一起：

- **谁来跑**：CLI 自带的 Bash（2～10 分钟超时、输出原样进上下文）还是面板（不怕久、输出提炼、能排队、用户能看能停）。
- **Agent 等不等**：等到结果再往下（请求模型 1 次）还是放手、结果出来再叫醒（至少多 1～2 次，轮询一次再多一次）。

token 基本等于「请求模型的次数 × 上下文大小」。以前的后台命令是「面板跑 + 放手」：有用的是前一半，费 token 的是后一半。

## 决策

1. **久的、吵的命令交给面板跑，默认在工具里等到结果**。`run_background` 加 `wait`：`result`（默认）等到命令结束才返回，返回的就是提炼后的结果；`detach` 马上返回、结果推回，只在有不依赖它的事要并行时用；常驻服务固定不等。`request_build` 同样等到编完（排队时间也在里面）。
2. **等待的规矩只有一套**（`server/tasks/job-inline.ts`）：
   - 保活：这些工具标 `waits`，走流式响应带进度通知；等待期间让出 API 名额、不算空闲卡住（`host.yieldSlot`，和 `wait_agents` 一样）。
   - 上限：一次最多等 25 分钟（短于 CLI 的工具超时）；CLI 没带进度令牌时 240 秒。到上限返回「还没跑完，调 check_background 接着等」，不用结束这一轮。
   - 打断：消息进正在跑的对话只有 `steerTask` 一个入口（用户插话、父子对话、队友传话），它交出消息时调 `interruptWaits`，等待提前返回，命令接着跑。
   - 卡住：很久没输出的提醒（`bgStallNotice`）让等待带着提醒提前返回，由 Agent 决定停掉还是接着等；例行的「跑了很久」提醒在有工具等着时不发。
   - 只交一次：结果从工具里交了就不再推信；CLI 断开时已经等到的结果交回去照常推回。
3. **`check_background` 转成等待**：命令还在跑时等到它结束（或被上面几种情况提前返回）；只想马上看一眼写 `peek: true`。没有可等的照旧给当前状态。
4. **哪些命令交给面板跑**：固定分类表（`shared/command-scope.ts`）补上不带筛选跑整套测试的写法（`npm test`、`dotnet test`、`pytest`、`cargo test`、`go test ./...`……），和已有的编译、打包、装依赖、完整检查、项目里实测跑过一分钟的命令一起，前台跑时退回让它改用 `run_background`。因为默认等结果，分错的代价只是换了个地方跑。
5. **不让 Agent 给命令标类型**：前台命令用的是 CLI 的 Bash，加不了参数；模型也会标错。归类由面板按命令本身认。
6. **超时不等于该放手**：正常出输出但比 CLI 上限久的，换面板跑；很久没输出的是卡住，按第 2 条报出来，不学成规则。

## 后续分期

- 二期：所有异步项（后台命令、子任务、子对话、等别的对话、用户操作）进一个登记表，`wait_results` 一个入口；`wait_agents` 变别名；`end_turn`、`read_messages` 跟上。
- 三期：面板学到的命令规则理清（只学正常跑完超过一分钟或输出过长的，看最近几次的多数，卡住、失败、被停的不学），项目设置里可查、可删、可固定。
- 四期：用真实模型实跑核对请求次数。

## 不做

- 所有命令都交给面板跑：看输出的短命令（git diff、cat）会被提炼截短，cd 和环境变量状态会丢，CLI 自己的权限确认和沙箱也用不上。
