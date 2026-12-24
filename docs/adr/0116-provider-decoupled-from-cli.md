# ADR 0116：先选谁家的哪个模型，用哪个 CLI 跑由面板配

状态：已接受（设计稿 4 期「API 优先」） · 2026-12-24

- 影响范围：`shared/providers/`（新）、`shared/settings.ts` 的 `agentRun`、`server/exec/`（每次启动按「这一轮的设置」走）、`server/oneshot/`（新，一次性小活直连）、`shared/quota-resume.ts` 和 `server/tasks/quota-switch.ts`（备用供应商）、设置页「模型」、`web/src/components/ui/model-picker.tsx`。
- 关系：花费和全局上限见 [ADR 0117](./0117-one-price-rule-and-ledger.md)；「CLI 的差异写进 CLI 定义」照旧，新加的登记项是 `auth.api.autoFor` 和 `permissions[].noAsk`。

## 背景

用户以后在面板里主要用按量付费的 API 模型（例如 DeepSeek），高级模型去厂商自己的软件里用（用户 2026-12-24）。原来的设置是反着来的：先选一个 CLI，再给这个 CLI 绑一家 API、配三档模型。要用两家供应商就得占两个 CLI，新用户要先弄懂「Claude Code 可以跑 DeepSeek」才能开始；工作流的节点固定跟默认 CLI，三档只能是同一家；一家断网，整个面板就停在那里。

## 事实核对

| 位置（改之前）                             | 现状                                                                              |
| ------------------------------------------ | --------------------------------------------------------------------------------- |
| `CliSettings.authMode / apiId`             | 一个 CLI 同一时刻只能绑一家；环境变量、并发名额、写配置文件、算上下文都从这一处取 |
| `agentRun`                                 | 只算出 CLI 和模型，没有「哪家」；档位只在这个 CLI 自己的三档里找                  |
| `nodeAgentRun`                             | 工作流节点固定用默认 CLI 的三档                                                   |
| `prepareAuth`                              | 按「一个 CLI 一家」写 Pi、Command Code 的配置文件，换一家就删掉前一家的条目       |
| 额度用完换备用（`shared/quota-resume.ts`） | 直接改对话选的模型，换完不知道原来选的是什么；工作流不支持；断网、5xx 不算        |
| 起标题、提炼经验、工作总结、AI 创建        | 一律起一个 CLI，只配了 API、没装 CLI 的用不了                                     |

## 决策

1. **凡是有 `cli + model` 的地方，`model` 可以写「供应商::模型」**（`ds::deepseek-v4-pro`；用账号是 `account:codex::…`），不加新字段。解析和拼装只走 `shared/providers/ref.ts`。
2. **全局三档**（`settings.tiers`）：强、中、弱各写一个「供应商::模型」，可以分属几家。填了任意一档就算启用；没启用时一切照旧，跟默认 CLI 自己的三档。没点名 CLI 的角色、对话、工作流节点都跟它走。缺的一档用别的档补，界面上标明。
3. **用哪个 CLI 按协议配**：Anthropic → Responses → Chat 依次找 CLI 定义里 `auth.api.autoFor` 登记的那个（现在分别是 Claude Code、Codex、Pi）。角色、对话点名的 CLI 最先；其次是会话现在所在的 CLI（跑得了就留着，会话不断）；再是供应商上点名的。
4. **每次启动按「这一轮的设置」走**：`runSettings(settings, run)` 把这一家的地址、密钥、协议、那一档的强度和上下文套进这个 CLI 的设置，只在内存里，不写回。之后的代码都从它取。直接拿 `cliSettings(settings, run.cli)` 会把 A 家的模型、甚至密钥发到 B 家的地址，`scripts/rules-check.mjs` 第 27 条拦。换到的不是这个 CLI 自己绑着的那家时，CLI 环境变量（连同系统环境）里写着的地址、密钥和 `auth.api.dropEnv` 登记的那几个这一轮清空（`strangerEnv`）：那是给原来那家的，留着会跟着请求一起发过去。
5. **选不了就说清楚，不悄悄换**：供应商删了、模型没了、协议对不上、CLI 没装或停用、密钥解不开、没填密钥或地址，这一轮不启动，原因写进对话（`server/exec/api-ready.ts`；本机接口不用密钥）。没填时不能让 CLI 自己去报：没有这家的密钥，Claude Code 会拿登录账号的令牌发给这家；没有地址，会把这家的密钥发到官方地址。同一份配置在两台机器上不会跑出不同的 CLI。
6. **备用供应商只记改道，不改用户选的**：这一轮失败收尾后（额度、限流、断网、5xx、一直没响应），按备用顺序记一条 `quotaResume.swaps`，`convRun` / `agentRunWith` 启动时照着换；点「换回去」清掉就是原来的。密钥不对、模型名不对、到了花费上限不换，那是要用户处理的。对话、工作流、子任务同一套。
7. **一次性小活直连接口**（`server/oneshot/`）：走供应商的面板自己请求，不起 CLI；用账号登录的、要读项目代码的仍走 CLI。直连失败不退回 CLI、不重试，报接口原话。
8. **换 CLI 会连带少了「执行命令前问不问」的，要写出来**：Pi 的「全部工具」没有确认环节（`permissions[].noAsk`）。选择器、三档、备用顺序、供应商卡片旁边都写；自动换到备用时写进对话里那一行。

没选的做法：

- **面板自己写一个执行引擎直接调模型接口**：改文件、跑命令、压缩、权限要全部重做一遍，还要跟着各家模型调。CLI 已经做得很好，缺的只是「谁来决定用哪个」。
- **给角色、对话、备用顺序各加一个 `api` 字段**：存模型的地方有十几处，每处都要改结构、写迁移，漏一处就是「模型是 A 家的、地址是 B 家的」。写进同一个字符串，漏认的地方会报「模型名不对」，看得出来。
- **没装就自动换一个能跑的 CLI**：两台机器表现不一样，用户不知道为什么。
- **换备用时直接改对话选的模型**（原来的做法）：换不回去，工作流也没有这个字段可改。

## 操作清单 / 契约

| 要做的事                        | 入口                                                                     |
| ------------------------------- | ------------------------------------------------------------------------ |
| 对话这一轮用谁跑（含临时改道）  | `convRun(角色, task, settings)`（`shared/providers/redirect.ts`）        |
| 工作流节点                      | `agentRunWith(nodeAgentRun(角色, 档), settings, swaps)`，同一个文件      |
| 没有对话的（小活、预览）        | `agentRun({ cli, model }, settings)`（`shared/settings.ts`）             |
| 这一轮的 CLI 设置、整份设置     | `runCliSettings(settings, run)`、`runSettings(settings, run)`            |
| 起 CLI                          | `invokeCli({ settings: runSettings(…) })`，不给就是用存着的那份          |
| 要一段文字的小活                | `askOneshot`（`server/oneshot/index.ts`）                                |
| 界面上选模型、显示是谁家的      | `ModelPicker`（`web/src/components/ui/model-picker.tsx`）、`useRunLabel` |
| 新 CLI 想自动接某种协议的供应商 | 在它的定义里写 `auth.api.autoFor`（[cli-config.md](../cli-config.md)）   |

## 与现有实现的关系

- `clis[x]` 的登录方式、绑的 API、三档都留着，意思变成「点名用 x 时」：角色或对话点了名的照旧按它走。
- 迁移 0028：默认 CLI 走 API 的，把它的三档搬成全局三档，搬前搬后算出来的模型一样才搬；账号登录的什么都不动。会话开在别的 CLI 里的老对话把 `task.cli` 钉成现在的 CLI，不会一升级就换人。用户第一次在设置页填三档时做同样的事（`server/tasks/pin-cli.ts`）。
- 迁移 0029：供应商的密钥从设置文件搬进加密存放，见 [storage.md](../modules/server/storage.md)。
- 同一个 CLI 换供应商时会话能不能接着用，照 CLI 定义里的 `modelSwitch`；节点、子任务换了家就开新会话（`shared/tasks/step-session.ts`）。
- Pi、Command Code 的配置文件按供应商各写各的条目，运行时只加改自己那条；供应商从设置里删了才清（`server/cli/provider-entries.ts`）。

## 后果

- 加一家供应商、确认三档就能开始用，不用先懂哪个 CLI 能跑它。
- 启用全局三档以后，换默认 CLI、把某个 CLI 从 API 切回账号，都不影响没点名的角色和对话。这两处旁边写明了，带跳到「模型」页的链接。
- 只有 Chat 协议的供应商（豆包、混元、千帆、硅基流动、OpenRouter、xAI、Mistral、Groq、Ollama）都靠 Pi 跑。去掉 Pi 要先把 `openai-chat` 登记给别的 CLI。
- 退回旧版本：`clis[x]` 原样在，照常跑；升级后新写的「供应商::模型」旧版本认不出来，密钥要重填。写在两个迁移的 `older` 里，退回前会列给用户看。

回归：`shared/providers/*.test.ts`、`server/exec/run-setup.test.ts`、`server/exec/still-current.test.ts`、`server/tasks/{quota-resume,patch-provider}.test.ts`、`server/oneshot/index.test.ts`、`server/migrations/0028-global-tiers.test.ts`，端到端 `02-workflow`、`03-chat`、`14-accounts`，界面 `06b-add-provider`。
