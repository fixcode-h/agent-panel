---
paths: shared/live/task-live.ts, shared/live/task-row.ts, server/tasks/live.ts, server/tasks/page-feed.ts, web/src/lib/live/store.ts, web/src/lib/live/events.ts, web/src/lib/live/page-stream.ts, server/page-events.ts, server/tasks/push/**, web/src/lib/live/task-watch.ts, web/src/lib/task-stream.ts
---

# 对话的运行时状态（TaskLive）和全局事件流

## 运行时事实只进 TaskLive，页面不自己推状态

- 规则：进程、后台命令、子对话计数这类服务端才知道的事实加进 `shared/live/task-live.ts` 的 `TaskLive` 和 `taskLiveOf`，只在 `server/tasks/live.ts` 算；不往 `Task` 上叠字段，也不写盘（`NOT_STORED_FIELDS`）。页面只读 `live`，不调 `taskState` 一类。
- 起因：重构前各路由各叠一份运行时字段，漏叠的接口在页面上算出另一个状态（侧栏转圈和首页、浮条对不上）；`jobs` 还被顺手写回磁盘。
- 防线：`scripts/rules-check.mjs` 第 22 条；`shared/live/task-live.test.ts`、`server/tasks/store.test.ts`。

## 页面的常驻连接只开一条

- 规则：页面要服务端主动推的东西挂到 `/api/app/events` 上（服务端 `signalPages` / `addPageFeed` / `sendPage`，页面 `subscribePage` / `openPageStream`），不另开 SSE。浏览器对同一地址最多 6 条 HTTP/1.1 连接、所有标签页共用。只给某个页面看的大包（对话推送）让页面用连接 id 登记，发一包等页面收下再算下一包。
- 规则：断线重连、在后台让出连接再切回来，中间的推送都丢了：订阅的地方要么每次给整份，要么在 `onReconnect` 里补取。
- 规则：测「很多标签页」要连休眠的一起测：无头浏览器和 Playwright 里后台标签页的 `document.hidden` 一直是 false、也冻不住，直接用 CDP 开有界面的 Chrome（`Target.activateTarget` 切页、`Page.setWebLifecycleState` 冻结）才和真的一样。
- 起因：全局事件流第一版单开 `/api/events`，每个页面三条；并掉以后对话推送仍单独占一条，2026-12-23 查出开到第三个对话标签页整个面板卡死。
- 防线：`scripts/rules-check.mjs` 第 25 条；`node scripts/ui-check.mjs 02o`（开 7 个标签页）。
