# grants：授权（弹不弹卡、记不记住）

- 状态：documented
- 职责：一次操作要不要问用户：自动放行来源、统一的授权入口、对话里记下的授权（放行规则、拒绝过不再问的、推送授权、从父对话带来的）、放行和拒绝在对话里怎么显示
- 源码：`shared/grants/`、`server/grants/`、`shared/allow-rules.ts`、`shared/push-auth.ts`、`server/exec/ask-request.ts`、`web/src/components/tasks/GrantActions.tsx`、`web/src/components/tasks/GrantRulesButton.tsx`
- 入口：`server/grants/gate.ts`
- 关键词：授权卡、本对话不再询问、放行规则、自动放行、自动允许、grantGate、autoGrant、task.grants、push:remote、推送授权、子对话继承授权、门禁放行、规则键、GrantVia、run_background、后台命令授权、运行命令卡、拒绝并记住、按你之前的拒绝处理、同一个询问、askKey、deniedBefore、denied-before
- 更新：2026-12-25

为什么这么定见 [ADR 0105](../../adr/0105-grant-gate.md)。授权卡的样子（拒绝 / 允许 + 「本对话不再询问」勾选框）见 `web/src/components/tasks/GrantActions.tsx`。

## 入口

| 文件                          | 做什么                                                                                                                                                           |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server/grants/gate.ts`       | `grantGate`：面板自己发起的授权（插件确认、自建工具、启动工作流、cherry-pick、门禁放行、后台命令）唯一入口。先看用户拒绝过没有，再问自动放行来源，都没命中才弹卡 |
| `server/grants/background.ts` | `backgroundGrant`：`run_background` 的命令要不要问，和 CLI 自己跑命令同一套判断、同一类卡                                                                        |
| `server/grants/auto.ts`       | `autoGrant`：自动放行来源注册表，按登记顺序问，第一个命中的说了算。CLI 的权限请求（`server/exec/ask-request.ts`）也问这份                                        |
| `server/grants/mode.ts`       | `grantMode`：这一轮选的权限档位怎么影响自动放行（CLI 定义里的 `autoAllow`、`askWrites`），`autoGrant` 和 `backgroundGrant` 都按它判断                            |
| `server/grants/denied.ts`     | `deniedBefore`：用户拒绝过这一个询问、选了不再询问的，直接按拒绝处理。`grantGate` 和 CLI 的权限请求都先问它，再问 `autoGrant`                                    |
| `server/grants/record.ts`     | `recordGrant`：放行、按之前的拒绝处理都在对话数据里记一条，并挂到对应的工具卡片上（有调用编号按编号，没有按命令开头 / 标题）；显不显示见下面「对话里怎么显示」   |
| `server/grants/passed.ts`     | 门禁放行卡上刚允许的那条命令：CLI 的权限确认紧跟着来时认一次，不弹第二张卡                                                                                       |
| `shared/grants/ask-key.ts`    | `askKey`：「同一个询问」怎么算（记住拒绝用）                                                                                                                     |
| `shared/grants/store.ts`      | `task.grants` 的读写：`grantAllowed`、`addGrant`、`removeGrant`、`grantsBefore`（撤回）、`inheritedGrants`、`pushAnswer`                                         |
| `shared/grants/kinds.ts`      | 授权类型注册表：规则键的前缀是哪一种授权、卡片上给不给「本对话不再询问」                                                                                         |
| `shared/grants/sources.ts`    | 放行来源怎么显示（小标、完整说法、能不能撤销），按 `GrantVia`                                                                                                    |
| `shared/allow-rules.ts`       | 从一次请求算规则键（命令不分程序、文件按目录、工具按名字），`ruleText` 给人看的说法                                                                              |
| `shared/requests/answer.ts`   | 用户在卡片上点了以后：勾着允许的记规则，勾着拒绝的记那一个询问，推送授权卡记 `push:remote`                                                                       |

## 数据

对话上的授权都在 `task.grants` 里。`rules` 是规则，每条 `{ rule, at, from?, denied?, label? }`：

- `rule`：规则键，前缀见 `shared/grants/kinds.ts`（`command:`、`file:`、`tool:`、`plugin:`、`gate:`、`ctool:`、`workflow:start`、`cherry-pick:start`、`push:remote`）。
- 比对时文件规则含子目录：放行过 `file:src/`，`src/ui/a.ts` 也不问（`grantAllowed`）；其余的要一字不差。
- `at`：记下的时间。撤回对话时按它砍：撤回点之后点的授权去掉。迁移来的旧规则没有时间（空串），撤回时按「之后点的」算，重新问。
- `from: 'parent'`：开子对话时从父对话复制来的。子对话里可以单独撤，不影响父对话；父对话之后新点的不会补给已经开着的子对话。推送授权（`push:remote`）和「没做完不收尾」的放行（`gate:keep-going`）说的只是父对话自己，不复制。
- `denied`：记成拒绝的，不算放行：推送授权拒绝过，或者授权卡上勾着「本对话不再询问」点了拒绝（见下面「拒绝也记住」）。后一种的 `rule` 是 `ask:<指纹>`，`label` 写是哪一个询问，撤销列表按它显示。

`released`：用户放行「没做完不收尾」这一次的时间，管到用户自己下一次发话（`stopReleased`；父对话转述时附的用户原话也算），点「继续执行」作废；其余门禁的「放行这一次」只在内存里（`server/hooks/overrides.ts`）。见 [ADR 0070](../../adr/0070-user-instruction-override.md) 2026-12-23 更新。

旧字段 `allowRules`、`remotePush`、`remotePushAt` 由迁移 0023（`server/migrations/0023-task-grants.ts`）收进来。

## 拒绝也记住（用户 2026-12-23）

授权卡勾着「本对话不再询问」点拒绝，同一个询问之后直接按拒绝处理、不弹卡。允许和拒绝的范围不一样：允许按类记（所有命令、同一个目录……），拒绝只记这一个询问，不会把整类操作都拒掉。

- 同一个询问（`askKey`）：运行命令只看命令原文，CLI 自己跑的和 `run_background` 的算同一条；门禁放行卡看是哪个门禁拦了什么；其余要标题、详情、改动都一样。拿不准就多问一次。键在建请求时算好放在 `TaskRequest.ask`；卡上没有勾选框的（没有 `rule`）不记。
- 先于自动放行：后来又勾了「所有命令都不再问」、换成不确认的权限档位，点名拒绝过的那一个还是拒绝，直到撤销。
- 看得见：对话里留一行、工具卡片上标「按你之前的拒绝处理」（`via: 'rule'` 加 `denied`）。状态行「放行规则」浮层里允许和拒绝在一处看、逐条撤，撤掉后重新问。入口显不显示、写几条由 `shared/grants/notes.ts` 的 `grantSummary` 定：只有拒绝时不写「0 条」，撤完没有东西可看了就收起。界面检查 `scripts/ui/02q-grant-deny.mjs` 从拒绝走到放行、撤销整圈点一遍。
- 卡片标题要写明是哪一个操作（门禁放行卡写被拦下的命令、文件，门禁名写在详情里：放在前面，窄的地方先被截掉的就是命令）：点完以后对话里那一行、「放行规则」的列表、父对话上的子对话授权行都只显示标题，只写种类时拒绝过两个就分不清。
- 按钮：勾选框默认勾着，随手点「拒绝」不该在不知情时记下，所以勾着时按钮写「拒绝并记住」，勾选框下面一行写明两边各管多大范围；不勾是「拒绝」，只管这一次。
- 用户又提起（用户的指令优先，ADR 0070）：拒绝之后用户又发过话（发消息，或者在提问卡上答了话：说明里就是让 Agent 去问用户的），回给 Agent 的说明里带 `request_override`（门禁名 `denied-before`），用户在卡片上同意就撤掉那条拒绝并放行这一次；没发过话就只让 Agent 在回复里问。放行卡本身被记住的拒绝只管到用户下一次发话。用户自己的话已经让面板认出来的（点名工作流、说过要 cherry-pick）根本不弹卡，也就不受影响。
- 撤回对话时和别的规则一样按时间砍，不带给子对话。

## 对话里怎么显示

- 自动允许的不标、不占行（用户 2026-12-25）：绝大多数命令都是默认放行的，每张卡都标「只读，自动允许」「不用确认，自动允许」等于没标。要查时点开那张工具卡片，或者看输入框上方的「放行规则」（次数、逐条翻看、撤销）。设置 → 组件「放行小标」能打开。
- 没挂上工具卡片的自动允许记录只有「放行规则」里看得到，所以那里要能翻到第一条；工作流节点的输出分段（`web/src/components/tasks/step-runs.ts`）也跳过它们，不然并行节点会多出空卡片。
- 按之前的拒绝处理的一直标：那次调用没有执行，用户要看得到。挂不上卡片的同一条连续几次合成一行。
- 用户自己在授权卡上点的允许、拒绝照旧一行。
- 规则在 `shared/grants/notes.ts` 的 `grantNotes`，画法在 `web/src/components/ui/grant-badge.tsx`。

## 自动放行来源

按顺序：工作流或节点自带的授权（`preset`）→ 这个对话的规则（`rule`）→ 项目测试步骤里的命令（`test`）→ CLI 自带的查找、读文件工具（`readonly`）→ 不是要确认的命令（`safe`，`shared/shell/risky.ts`：只有删除、提权、提交 / 回滚、推送、发布、结束进程、看不出在跑什么的才问）→ 门禁放行卡上刚允许的那条（`user`）→ 权限选的是不确认的一档（`mode`）。

`safe` 命中后再由 `safeKind` 定小标写哪一种：只把项目里的文件签出或加进 P4（`vcs`）、整条只读（`readonly`）、其他（`safe`）。平常这三种只是说法不同，放不放行都只看 `riskyCommand`；只有下面的「只读」档位例外。

### 「只读」档位（用户 2026-12-23）

CLI 定义里标了 `askWrites` 的权限档位（现在只有 Codex 的「只读」）收紧 `safe` 这一种来源：命令要是 `safeKind` 认出的 `readonly` 才放行，改文件、联网、别的认不出的都弹卡，卡上照样能勾「本对话不再询问」。其余来源（工作流自带、本对话规则、测试步骤、门禁放行）不变。以前不看档位，选了「只读」的 Codex 申请越过沙箱跑 `npx prettier --write`、`curl -X POST` 都被自动同意，用户一张卡都看不到。

- 交给 `run_background` 的命令由面板执行、不在 CLI 的沙箱里，这一档同样只放行只读的，不然换个入口就绕过去了。
- 派出去的评审（评审子任务、全能对话开的评审子对话，`dispatchedReview`）照默认规则，不多弹卡；评审角色改文件、提交另有只读身份守卫拦。
- 别的档位都不标，包括 Claude Code 的「逐项确认」：给它们收紧，循环、PowerShell 查询又会每条弹卡（用户 2026-12-21 要去掉的那种）。每个 CLI 每一档的结论在 `server/grants/mode.test.ts` 的表里，加档位时补一行。

新加一种来源：`GrantVia`（`shared/schema.ts`）加一个值，`server/grants/auto.ts` 的 `SOURCES` 和 `shared/grants/sources.ts` 各加一条。不在调用的地方另写判断。

## 要加一种会弹卡的操作

调 `grantGate(ctx, { rule, label, title, detail, step, agentId })`，按返回的 `allow` 走。规则键的前缀先在 `shared/grants/kinds.ts` 登记；不想给「本对话不再询问」就传空的 `rule`。不要直接调 `panelRequest` 再自己判断规则、自己留记录。

## 命令卡

用户 2026-12-21 定：命令默认放行，只有 `riskyCommand` 认出来的才弹卡（「只读」档位例外，见上面）；命令卡一律带「本对话不再询问」，规则键是 `command:*`，勾上就是这个对话里所有命令都不再问。不再按程序 + 子命令分规则。旧版记下的 `command:git status` 这类对不上现在的键，留在对话里只当记录显示。

`run_background` 交给后台跑的命令同样要过：装在 `server/exec/run-setup.ts` 的 `grantCommand` 上，`riskyCommand` 认出来的弹同一种命令卡，勾过 `command:*` 或权限选了不确认的一档就不问；平常的编译、测试不弹也不留记录（「只读」档位要弹）。没同意时工具直接告诉 Agent 命令没有执行。自建工具、插件自己交给后台的命令不走这一步。

## 边界

- 子对话继承不带推送授权：子对话在独立分支里本来就不能推。
- 提问（`kind: 'question'`）不走放行规则，只有「我不在」开着时由面板按推荐项替用户选（`server/exec/away-pick.ts`）。
- 危险命令守卫在执行前拦（`server/hooks/guards-danger.ts`），不靠授权卡，勾过「本对话不再询问」也拦：只拦删整个项目、家目录、盘符根、面板数据目录，强推，丢掉整个工作区改动这一级；用户要放行走 `request_override`，卡片同样经 `grantGate`。
- 授权卡防的是误操作，不是安全隔离（设置 →「授权卡」顶上写着）。Agent 用命令直接调面板接口替用户点卡，由面板接口守卫拦（`server/hooks/guards-panel-port.ts`，ADR 0011 的 2026-12-23 更新）；真要绕总有办法，别把授权卡当沙箱。
