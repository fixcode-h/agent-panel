# ADR 0105：授权只走一个入口，对话里的授权存成一份带时间的记录

状态：已接受（用户 2026-12-18 定「按推荐的来」） · 2026-12-18

- 影响范围：`server/grants/`（`gate.ts`、`auto.ts`、`passed.ts`、`record.ts`）、`shared/grants/store.ts`、`shared/schema.ts`（`Task.grants`）、`server/migrations/0023-task-grants.ts`、`shared/push-auth.ts`、`shared/restore/rewind.ts`、`server/tasks/spawn-child.ts`，以及四个调用方：`server/exec/plugin-confirm.ts`、`server/custom-tools/agent.ts`、`server/grants/workflow.ts`、`server/hooks/overrides.ts`。
- 关系：接着 ADR 0051（审批卡能在这个对话里一直允许）、ADR 0070（用户放行门禁）。模块说明见 `docs/modules/grants/README.md`。
- 设计稿：「授权体系优化与重构设计」（2026-12-18）第 4.1 节，对应问题 A4、A5、A6、A8、B1–B4。

## 背景

「要不要弹卡」这串判断（工作流自带授权 → 对话规则 → 弹卡 → 记规则 → 留记录）在五个文件里各写了一遍，口径不齐：有的认工作流自带授权、有的不认，有的留记录、有的不留。对话里的授权分三处存：`allowRules`（只有规则键）、`remotePush`、`remotePushAt`，由此带出几个用户能碰到的问题：

- 撤回对话后，撤回掉的那段里点的「本对话不再询问」还在生效（规则没有时间，没法砍）。
- 子对话不继承父对话的规则，父对话里允许过的同一类命令，每开一个子对话都重新问。
- 门禁放行卡上允许以后，CLI 自己的权限确认还会为同一条命令再弹一张。

## 决策

1. **面板发起的授权只走 `grantGate`**（`server/grants/gate.ts`）：先问自动放行来源，命中就留记录直接放行，否则弹卡，用户勾着允许就记规则。调用方只给「规则键、说法、标题、详情」，不再自己判断。
2. **自动放行来源是一张注册表**（`server/grants/auto.ts`）：CLI 的权限请求和 `grantGate` 问同一份，新来源只加一条登记。
3. **对话里的授权存成一份** `task.grants.rules`，每条带时间、来源和是否记成拒绝；推送授权并进来，规则键 `push:remote`。读写只走 `shared/grants/store.ts`。旧数据用迁移 0023 一次搬完，不留读时兼容。
4. **撤回按时间砍**：撤回点之后记下的授权去掉；从父对话带来的保留；没有时间的旧规则按「之后点的」算、重新问（宁可多问一次）。
5. **子对话开的时候复制父对话放行着的规则**，标成「父对话带来的」，在子对话里能单独撤。推送授权和记成拒绝的不带。之后父对话新点的不补发：已经在跑的子对话突然多出权限不好解释。
6. **门禁放行的那条命令，CLI 的权限确认认一次**（`server/grants/passed.ts`）：只认同一条命令、一分钟内、一次，只在内存里。

## 没选的做法

- 子对话实时读父对话的规则（不复制）：撤销父对话的规则会让正在跑的子对话中途变卦，子对话里也没法单独撤。
- 规则做成项目级或全局：用户 2026-12-17 明确只要「本对话不再询问」。
- 迁移时给旧规则补一个时间（比如迁移当时）：补出来的时间会让撤回把它们当成「撤回点之前点的」而保留，和实际不符。

## 后果

- `Task` 少两个字段（`remotePush`、`remotePushAt`，`allowRules` 换成 `grants`）。
- 演示后端和真后端共用 `shared/grants/store.ts`、`shared/requests/answer.ts`，没有各写一份。
- 命令怎么切段、哪些算只读还在 `server/exec/redirect.ts` 和 `shared/allow-rules.ts` 各有一份，三期统一（设计稿 4.2）。
