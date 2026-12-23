---
paths: server/runtime/**, server/disk/**, server/custom-tools/run.ts, server/plugins/services.ts, server/bg/**
---

# 没人接的 error 事件

## 起进程、开文件流就地接 error，不靠进程级兜底

- 规则：`spawn` 的子进程、`createWriteStream`、`createReadStream`、`net.connect` 的 `error` 事件都要有人接，外层的 try/catch 接不到。边跑边写的日志用 `server/disk/log-stream.ts` 的 `openLogStream`；读完再转的用 `pipeline`，不用 `a.pipe(b)`（`a` 出错不会传给 `b`）。
- 规则：`server/runtime/faults.ts` 兜得住的只是不退出，提示里只有系统的原始报错，用户不知道是哪件事失败了。日志里看到「没接住的错误」就去那里补上处理。往白名单里加新的一类时只加系统调用报的错，不加程序自己抛的。
- 起因：Lua GM 扫描、启动编辑器各带崩过一次面板，都是只补了当处；2026-12-23 又查出面板两处、UE 插件三处没接的文件流，才加了进程级兜底。
- 防线：插件仓库（fixcode-h/agent-plugins）的 `npm run check` 会拦没接 error 的子进程和文件流；`scripts/e2e/19-crash-guard.mjs` 核对兜底。面板这边漏接的还没有检查，人工。
