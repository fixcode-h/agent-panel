---
paths: server/exec/process.ts, server/exec/orphans.ts, server/exec/proc-stats.ts, server/presence.ts, server/tasks/**, shared/task.ts
---

# CLI 进程：停止、保活和回收

## 停下要有原因，保活只按时间回收，收口后不留进程

- 规则：`stopTask(id, reason)` 的 `reason` 必填，只有用户点 `/stop` 传 `'user'`，其余按原因传（收尾、换 CLI、归档、删除、重启、页面切走、打断）；异常退出走失败，不归成停止。
- 规则：会话「彻底完成」时不分独立分支都 `cancelWait/stopTask` + `await entry.done` + `background.stop`，worktree 回收只在 `isolated` 做；空闲会话只按「离开后保留」的宽限回收（`presenceGraceMinutes`，`server/presence.ts` 的 `evict`），没看过的回复也共用这一段。用户 2026-11-02 决定取消保活的全局数量上限（`keepAliveLimit` / `keepAliveVictims` / `enforceKeepAlive`）和单独的「未读回复保留」（`unreadGraceMinutes`）：大量空闲对话不会再因为超过 N 个被结束，代价是空闲进程可能更多、内存紧张时更明显。
- 规则：任务收口后不能拿「进程还活着」当理由留着它：收尾落 `resolved` 后按 owner 再核对一次，另有启动 + 每小时的兜底回收（判定只用 `taskSettled`）；发出停止后确认退出才丢登记（杀不掉就写回）。
- 规则：面板起的 CLI 记在 `run/cli-pids/<面板 pid>.json`，每个实例只写、只删自己那份（共用一份再读盘合并会被别的实例退出清空、并发登记覆盖）；清理只写已退出实例的文件，「面板还活着」要 pid 在**且**命令行像 `server.mjs` / `server/index.ts`（认 `./` 和引号路径，宁多认）。
- 起因：12 个对话各留一个进程没被闲置回收收住（当时靠保活数量上限兜底，上限已在 2026-11-02 取消）；共用目录的子对话 `resolved` 后 CLI 一直留着，用户报「4 小时前启动的进程没退」。
- 防线：`server/presence.test.ts`、`shared/tasks/stage.test.ts` 的保活用例；`server/exec/orphans.test.ts` 的登记分账、启动清理、兜底回收、写回登记；`server/tasks/restart.test.ts` 的「已收口的不再拉起」。

## 事后会变、会补上的消息字段必须进 messageStamp；停止要杀到孙进程

- 规则：界面靠 `messageStamp` 判断消息变没变，工具行的 `running`、`ms` 这类决定转圈和耗时的字段必须进 stamp，否则服务端收掉了界面也不刷新。落盘用的也是这份指纹：消息记下之后才单独补上的字段（会话位置 `turn`、送达情况、改动卡片 `turnChanges` 和撤销过没有、「待你决定」的回答、汇报被取代的标记）不进 stamp，就只在内存里，面板重启后没了（2026-12-23 发现撤回位置从没写进过对话文件；改动卡片也因此要刷新才出来、重启后没了，31b59b3fb；同一天又查出工作流的「待你决定」答过了，重启后又变回没答）。停止后台命令用 `killTreeDeep`：先拍进程表快照，按 ppid 把子孙都杀掉，Windows 上父进程先退、孙进程被改挂（或 setsid）也能找到。
- 起因：用户 2026-10-23 反馈「强制停止对话，不会终止后台运行命令」，截图里 `git config…` 一直转圈：stamp 没包含 `running`，停止的更新推不到界面；`taskkill /T` 找不到已经脱离父进程的孙进程。
- 防线：`shared/tasks/stage.test.ts`、`stamp.test.ts` 的 `messageStamp` 用例；`server/exec/proc-stats.test.ts` 的 `descendants` 用例。

## 拿复用的进程快照判「进程没了」，要看进程是不是比快照新

- 规则：`processSnapshot()` 的结果会复用几秒，比它晚启动的进程不在里面。要据此清登记、判残留的地方一律用 `goneFromSnapshot(e, map)`（或给 `cleanableClis` 传 `since: snapshotSince()`），只认「快照里没有、而且是快照开始查之前起的」；比快照新的照登记列出来，内存等下次刷新。
- 起因：界面检查迁到真服务端时发现，对话刚启动就查进程面板，CLI 的登记被旧快照当成残留清掉，之后这个对话一直显示「没有在跑的进程」，进程也不再归它管。
- 防线：`server/exec/proc-stats.test.ts` 的 `goneFromSnapshot` 和「比快照还新的进程」用例；`scripts/ui/02c-element-pick.mjs` 的「任务-对话进程-本对话」。
