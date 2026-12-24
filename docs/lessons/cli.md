---
paths: shared/clis.ts, shared/clis/**, shared/cli-spec.ts, shared/settings.ts, shared/accounts.ts, shared/models/catalog*, shared/models/limits.ts, server/models.ts, server/accounts.ts, server/cli/**, server/install.ts, docs/cli-config.md, docs/model-catalog.md, web/src/lib/cli-*.ts, web/src/components/settings/**
---

# CLI 定义、模型和思考强度

启动 CLI 进程、解析输出在 [cli-process.md](./cli-process.md)。

## CLI 才有的行为做成 CliSpec 字段，所有 CLI 按字段走

- 规则：某个 CLI 特有的东西（强度档位、强度是否跟着模型走、能否中途换强度、模型从哪读、账号怎么识别）写成定义里的字段（`shared/clis/*.json` 或 `shared/clis.ts`），代码只读字段，不按数值猜（usage 口径写 `inputExcludesCache`）；新字段同时登记进 `docs/cli-config.md`，并把已有的每个 CLI 过一遍。
- 起因：强度先只给 Command Code 写死档位（3ab9c74、bc33580 才改成跟着模型走），接 Pi 时又各补一遍 max 档和 reasoning（1456578、deacb24）。fc8a32f 猜 Pi 的缓存口径。
- 防线：`scripts/rules-check.mjs` 拦 `id === '<CLI 名>'` 这类分支；接新 CLI 走 `docs/cli-config.md` 的「接入检查清单」。

## 提示词里说「用你自带的某工具、面板会显示」前，先查每个 CLI 有没有、面板解析没有

- 规则：提示词或内置角色正文要求模型用 CLI 自带的工具（待办、计划、子 Agent），或许诺「面板会显示」，要按 CLI 定义的能力字段（如 `todos`）分别说；角色正文是静态的，写成「有就用、没有就……」，按 CLI 拼的那句放进 engine 拼的提示词。
- 规则：查「有没有」要连面板自己加的启动参数一起看：CLI 有这个工具，但面板默认关掉了（`shared/clis/codex.json` 的 `noBuiltinAgents`），对模型就是没有。
- 起因：86dc598c 让 Chat 页对所有 CLI 都说「用自带的待办，面板会显示」，Pi 没有待办工具、Command Code 的待办面板不解析；7d7762623 去掉了待办，同一份角色正文里的「用你自带的子代理」漏了，Codex 默认关着。
- 防线：`server/orch-mcp.test.ts`「Chat 模式的一轮」、`server/solo-mode.test.ts`「提示里是全能定位」。

## 面板写回 CLI 自己的配置时，写全 CLI 判断能力要的字段

- 规则：写 models.json / providers.json 这类文件，按模型目录原样写强度、上下文、是否支持思考，不按面板的档位过滤；写完用 CLI 自己的列表命令核对能选几档。先读 CLI 文档里模型条目和设置的全部字段，别只补报错的那一个。
- 起因：Pi 的 models.json 没写 `reasoning: true`，下拉只剩一档（deacb24）；Command Code 写回 `reasoningEfforts` 被档位过滤掉几档（bc33580）；Pi 没写 `thinkingLevelMap`，xhigh 被当成不支持。
- 防线：`server/cli/api-config.test.ts`。

## 按模型查能力统一走 apiModelInfo

- 规则：按模型查强度、上下文的地方都用 `apiModelInfo`（先换成 API 映射到的模型、带上 API 的协议），按模型记的表用 `apiModelKey` 去掉 provider 前缀再查。
- 起因：bda5817 映射后强度算错；执行前夹强度、设置页下拉没带协议，带前缀的模型查不到映射。
- 防线：`server/cli/api-protocol.test.ts`。

## 账号模式要把 API 模型映射为账号模型

- 规则：CLI 从 API 模式切回账号模式时，去掉 API provider 前缀和协议后缀，只把账号支持的模型 ID 交给 CLI；两个模式的模型下拉也分别取各自来源。
- 起因：Command Code 账号模式保留 `tokenapi/...-responses` 会先报未登录、登录后又报 `unknown model`。
- 补充：模型列表按「CLI + 登录方式 + 选的 API」分开缓存（`server/models.ts`、`web/src/lib/cli-models.ts`），切换后不等保存就换列表；账号方式去掉 CLI 自己接的接口（BYOK 组、带 API 前缀的模型）。
- 防线：`server/settings-auth.test.ts`；`scripts/e2e/14-accounts.mjs`「账号和 API」里查两种方式的列表。

## 「没选模型」也要显式传模型，不能把空值交给 CLI

- 规则：解析出的模型为空时不能原样传给 CLI（不带 `--model` 会退回 CLI 内置默认，第三方网关不认）；API 模式下空模型取 API 的第一个，和界面标「默认」的同一个。界面显示的默认和执行时的默认必须是同一处算出来的。
- 起因：模型设计对话 `model: ''`，启动不带 `--model`，Claude Code 用 claude-opus-5-5 打到 deepseek 网关报错（见 `docs/modules/shared/bugs/api-empty-model-no-model-flag.md`）。
- 防线：`server/cli/api-config.test.ts`。

## 改 CLI 的配置文件：没有要改的就不写，也不凭空建文件

- 规则：对 CLI 配置文件做「设几个键、删几个键」的改写时，改完和原来一样（包括文件本来不存在、要删的键也就不存在）就直接返回，不落盘；只差结尾空行的也算一样。判断条件别写成「一样 **且文件存在** 才跳过」，那样文件不存在时会建一个空的 `{}` / 空 toml 出来，在用户的 CLI 目录里留下面板的痕迹。「删一个键」的函数在没有这个键时要原样返回原文，不能顺手整理空行、补结尾换行：每次执行前都会走到，等于每次都在改用户的文件。往 CLI 目录写的新路径一律走 `server/cli/config-write.ts`、放在 `outsideScope` 里（ADR 0104）。
- 起因：账号方式下保存设置会跑「清掉面板以前写的 API 配置」，`~/.claude/settings.json`、`~/.codex/config.toml` 不存在时被建成了空文件；加假主目录守护测试时才发现（8f8451a）。2026-12-24 又一次：`unsetToml` 没找到要删的键也把连续空行压成一行，用 API 方式跑一轮 Codex，用户 `config.toml` 里自己留的空行就没了，「卸下后逐字相同」对不上才查出来。
- 防线：`scripts/e2e/18-outside.mjs`（假主目录里四个 CLI 各跑一轮，多出的文件必须在外写清单里且记了账；挂着时跑一轮，各 Agent 的配置一个字节都不变）、`server/accounts-api-env.test.ts`。
- 连带：改「会不会建文件」这类行为后，搜一遍端到端测试里直接 `readFileSync` 这些文件的地方（`scripts/e2e/14-accounts.mjs` 当时还按「文件一定在」读，CI 才红）；动了 `server/accounts.ts`、`server/cli/config-write.ts` 推送前要跑 `npm run test:e2e -- 14-accounts 18-outside`。守护测试比文件时要排除机器上别的工具在主目录里记的东西（CI 上 `gh` 写 `~/.local/state/gh`），本机没有不代表 CI 没有。

## 把「写配置文件」换成「扩展 / 参数登记」：同一份数据两条路的默认值不一定一样

- 规则：CLI 同一份配置能从文件读、也能从扩展或参数登记时，别假定两条路等价。换路之后用真 CLI 把「列模型」和「发一次请求」都跑一遍（本机起一个假的模型接口就行，不用账号），看缺省字段有没有被补上。
- 起因：Pi 的自定义 API 从写 `models.json` 改成扩展里 `pi.registerProvider()`（ADR 0104 四期）。读文件时 Pi 会给模型条目补 `input`、`cost`、`contextWindow`，扩展登记的不补：只有 `id` 的条目 `--list-models` 直接报 `reading 'includes'`，发请求报 `reading 'tiers'`。在扩展里按同样的默认值补上才行。
- 防线：扩展内容在 `shared/clis/pi.json` 的 `auth.api.files`；`server/accounts-pi-config.test.ts` 只核对文件和参数，补默认值这一步靠真 Pi 实跑，升级 Pi 后重跑一次。
