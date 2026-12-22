---
paths: scripts/ui/**
---

# 界面检查：改预置数据

界面检查的其他规则在 [ui-check.md](./ui-check.md)。

## 改演示数据用 patchDemoOnce，别在页面里改完 localStorage 再导航

- 规则：要在打开页面前改演示数据（开开发者模式、把对话改成执行中），用 `scripts/ui/task-page.mjs` 的 `patchDemoOnce(p, 名字, (db) => …)`：它在下一次导航、页面脚本运行之前改一次。不要 `p.evaluate` 改 `localStorage` 再 `goto`：当前页的演示后端（种子任务收尾、执行中的对话）还会把内存里的旧数据写回去，机器慢时改动被盖掉，断言看起来像功能坏了。
- 规则：两条相关断言在同一次运行里一起失败（例如「加载面板没出现」+「后台胶囊没出现」都依赖开发者模式），先查它们共用的前置状态有没有真的生效，再看功能本身。
- 起因：PR #253 的 `ui (a)` 偶发报「打开对话时没有出现加载面板」「后台还在连的实时更新没有留下任何入口」，同一提交推 dev 时通过；列表项出现前几毫秒种子数据还在写盘，开发者模式被盖回 false。
- 起因（第二次）：`02b-subagent` 的诊断报告一段在 dev 上连续失败七条，父对话在跑的模拟执行把「已收起」「没有报告」的旧数据写回去，单独跑也必现；改成 `patchDemoOnce` 后稳定通过。
- 防线：`node scripts/ui-check.mjs 02-task 02b-subagent`（多开几份并行跑加压）。

## 界面检查连的是真服务端：造场景走预置数据和真流程，不在页面里模拟

- 规则：分片用 `runRealShard`（`scripts/ui/harness.mjs`），服务端是真的、CLI 是假的（`scripts/fake-cli`）。存盘的数据用 `scripts/ui/seed/load.mjs` 的 `seedDemo` / `patchData` 放进去；只在服务端内存里的状态（活着的 CLI、等回答的确认点和授权卡、后台命令、工具调用记录）塞数据造不出来，要用 `scripts/ui/seed/live.mjs` 真跑一遍假 CLI 产生。页面里读写 `localStorage` 那个预置数据键的老写法还能用（桥到服务端的导入接口），新写的检查直接用 `patchData`。
- 规则：一个分片里的各个页面共用一个服务端。改了数据的块自己还原或排到最后；真发过消息后 CLI 还保活着，改预置数据前先 `stopAll`；按标题找对话把标题写全（只写「购物车」会命中子对话）；要慢请求用 `page.route` 拖，不靠后端假装慢。
- 起因：2026-12-18 删演示后端（重构设计第五期）。以前界面检查跑浏览器里模拟的后端，它从不回 409、不失败、没有进程，迁到真服务端时查出四个只在真后端才出现的 bug（确认框不关、更新后不重读、带图对话复制不成卡片、刚启动的 CLI 被旧进程快照清掉登记）。
- 防线：`scripts/ui/harness.mjs` 只剩 `runRealShard` 一个入口。

## 分片用到的外部命令自己放一份，不指望本机装了

- 规则：页面内容取决于 PATH 里有没有某个命令时（`claude`、`codex`、`gh`），分片把假的放进 `api.binDir`（排在 PATH 最前面）。开发机和云端容器里往往装了真的，本地一直通过，CI 上没有就列不出来。提交前用一份没有这些命令的 PATH 跑一遍。
- 起因：10236b6 的 `17-app-proxy` 要点「Claude Code」，本地列出来的是容器里真的 `claude`，CI 上等 30 秒超时。
- 防线：`scripts/ui/17-app-proxy.mjs` 开头放假的 `claude`；`scripts/ui/06-settings-agent.mjs` 放假的 `gh`。
