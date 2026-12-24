# mounts：挂载到 Agent（面板外的 Agent 共用约定、技能和工具）

- 状态：documented
- 职责：按每个 Agent 的勾选生成挂载目录（约定、技能、MCP 条目、自动保护的钩子），用户点了之后往它的配置里写指向、记账、照账撤掉，启动时检查还在不在；面板自己启动 Agent 时关掉挂载的那份；一起用的工具（UEToVS、EmmyLua）和项目 AGENTS.md 里的指路也从这里写
- 源码：`shared/mounts/`、`server/mounts/`、`shared/shared-doc/`、`server/shared-doc/`、`web/src/components/settings/mounts/`、`web/src/lib/mounts/`、`scripts/unmount-agents.mjs`
- 入口：`server/mounts/index.ts`
- 关键词：挂载、卸下、桌面版 Codex、面板外、共用技能、外面也用、收进面板、挂载目录、mount-picks.json、agent-mounts.json、agent-panel@agent-panel、.agents/skills/agent-panel、agent-panel:start、mcp_servers、旧挂法、清理脚本、unmount.mjs、unmount-agents.mjs、shared/AGENTS.md、通用约定、shared-doc.json、globalDocOverride、自动保护、钩子、hook.mjs、hook.log、Hooks need review、untrusted、trusted_hash、一起用的工具、companions、项目指路、agent-panel:tools:start
- 更新：2026-12-24

为什么这么定见 [ADR 0113](../../adr/0113-native-mount.md)（现在的挂法）和 [ADR 0108](../../adr/0108-mount-to-agents.md)（一段文字指路，只剩给没有原生入口的 Agent 和旧挂载）；自动保护、一起用的工具、项目指路见 [guards.md](./guards.md) 和 [ADR 0115](../../adr/0115-outside-guards.md)；技能怎么拆出通用正文见 [ADR 0107](../../adr/0107-skill-panel-part.md)。CLI 定义里的字段见 [cli-config.md 的 `mount`](../../cli-config.md)。

## 怎么走

1. **能挂什么**：`server/mounts/items/`（来源注册表）给出全部条目——约定、自带和插件的技能、插件的工具组、用户自己的技能和 MCP 服务。属于哪一类、默认勾不勾写在条目自己的声明里（`shared/skills/catalog.ts`、插件清单的 `mount`，格式 `shared/mounts/meta.ts`）；分类只在 `shared/mounts/categories.ts` 登记。
2. **勾了哪些**：`config/mount-picks.json` 只存用户明确选过的开和关，没选的跟推荐走。联动规则（勾技能带上工具、取消工具带掉技能）只有 `shared/mounts/picks.ts` 一份，页面先按它显示、再以服务端返回为准。
3. **算**：`plan.ts` 由条目和勾选算出一个 Agent 该挂成什么样，只算不写。
4. **写**：`apply.ts` 先生成挂载目录（`dir/`，只换有变化的文件），再写指向（`pointers/`，一种写法一个文件），最后记账。中途失败把这次写的退回去。
5. **页面**：`state.ts` 给出整份状态：每个 Agent 一行（状态、问题、会写哪几处、冲突、换新会少掉的技能）加全部条目。

所有改动经 `server/mounts/index.ts` 排队，不会两边同时改同一份配置。

## 挂载目录

```
<数据目录>/mount/
  unmount.mjs                     清理脚本，不依赖面板
  hook.mjs、hook.log              自动保护的钩子程序和它没做成时的记录
  claude/AGENTS.md                约定：说明 + 通用约定 + 用户的「全局说明」
  claude/.claude-plugin/…         本地插件市场的清单
  claude/agent-panel/             插件：.claude-plugin/plugin.json、skills/<名>/、.mcp.json（0600）、hooks/hooks.json
  codex/AGENTS.md
  codex/skills/<名>/
  pi/AGENTS.md                    只能文字指路的：约定后面带一份技能目录
```

- 形状跟着 CLI 定义的指向种类走（`dir/layouts.ts`），不按名字分。路径里不带版本号；整个目录是生成物，不进备份。
- 重新生成走 `refreshMounts()`：启动、插件变动（`server/skills/sync.ts`）、改技能或 MCP 库（`server/library.ts`）、保存全局说明（`server/deploy.ts`）、保存通用约定、插件的对外入口登记上（`onExternalMcp`）、改勾选。内容没变不写。
- `<数据目录>/shared/AGENTS.md` 是旧挂法指向的那份：以前有的继续更新，不再新建。

## 写在哪、怎么撤

- 指向的种类：`plugin-market`（Claude Code 的 `settings.json`）、`skills-link`（技能目录里一个链接，建不了就复制一份并跟着更新）、`mcp-entries`（`config.toml` 每个服务一张表）、`hook-tables`（`config.toml` 末尾一个事件一段 `[[hooks.…]]`）。约定那一段是另一种，`pointers/doc.ts` 加 `shared/mounts/block.ts`。
- 账本 `config/agent-mounts.json`（`shared/mounts/ledger.ts`）：写了哪个文件、哪一处、内容的指纹、补了几个空行、文件是不是新建的、发过哪些凭据。`via: 'native'` 是新挂法，`via: 'doc'` 是一段文字指路。
- 记账是写入的最后一步（`applyWrites`、`undoWrites` 的 `commit`）：账没记成，配置整体退回；不再用的凭据等账记好了才作废。
- 没有账、用户确认接手（`force`）时，文件里带面板标记的那几处当成旧账，这次不要的一起撤。挂载目录换了位置时，清掉 Claude Code 自己记的旧市场地址，不清的话下一个会话什么都读不到。
- 插件的入口还没登记上（刚启动）时，已经挂着的那一组照旧（`holdMounted`）：不撤条目、不换凭据。只给页面看的取条目带 `peek`，不发凭据。
- 改文件都是纯函数按原文改（`server/mounts/edit/json.ts`、`toml.ts`），不要解析完再整份写回：用户的缩进、换行、注释、键顺序、结尾有没有换行都要原样。读不通的文件不写，抛出「哪个文件、先修好」。
- 状态：没挂载 / 已挂载 / 旧挂法 / 有问题。问题：`overridden` 约定被别的文件顶替，`changed` 被改过，`missing` 少了一处，`target` 指过去的东西不在，`unreadable` 读不通，`extra` 有面板的标记但账上没有，`untrusted` 钩子写上了、用户还没在那个 Agent 里点信任（不算坏，状态照样是已挂载）。`changed`、`extra` 动之前要用户确认（`force`）。
- 已有同名 MCP 条目的不覆盖、不接手（页面上那一格灰掉说明）；认是不是面板写的，只看账本和条目上面那行 `# agent-panel:mount` 注释。

## 在面板里启动时

`panel-off.ts` 只加启动参数，不改用户的配置：Claude Code 把关掉插件、不读那份约定并进这一轮的 `--settings`；Codex 用 `-c skills.config=[…]` 逐个关技能。MCP 条目在 `server/mcp-library/plugin-entries.ts` 关（`mcpStore.offArgs`，只对配置里确实有的条目加）。关不掉的靠 `mountNote` 在系统提示词里说一句。

## 清理脚本

`node <数据目录>/mount/unmount.mjs`，Release 附件 `unmount-agents.mjs` 是同一份：照账本撤，账本没了按标记和固定名字找。`--dry-run` 只列不动，`--force` 连用户改过的一起撤，`--agent <id>` 只撤一个，`--data <目录>` 指数据目录。

源码是 `server/mounts/unmount-cli.ts`，打成单文件 `scripts/unmount-agents.mjs`。**改了它、`server/mounts/edit/`、`shared/mounts/block.ts` 或 CLI 定义的 `mount`，跑 `npm run gen:unmount` 重新生成**（单测会核对）。

## 改这里时注意

- 往 Agent 的文件写东西只能经 `outsideScope(cli, 'mount' | 'global-doc', …)` 加 `noteOutside`；种类由 `shared/cli/outside.ts` 从 CLI 定义算出来。
- 加一种能挂的东西：在 `items/` 加一个来源并在 `items/index.ts` 登记一行。加一种写法：`shared/mounts/pointer-schema.ts` 加一个 kind，`pointers/` 加一个实现，清理脚本跟着认得。
- 依据的 CLI 行为都由 `scripts/real-cli/mount-facts.mjs` 用真的 Claude Code、Codex 核对，只跑这一组：`REAL_CLI_ONLY=挂载 npm run test:real-cli`。CLI 升级后有一条红了，先改 CLI 定义。
- `scripts/e2e/18-outside.mjs` 核对只写了那几处、都记了账、挂着时面板里照常跑、卸下后每个文件和链接逐字相同；`scripts/ui/05e-mounts.mjs` 走一遍页面。两个都用临时用户目录里真的文件。
- 启动检查（`check.ts`）同一个问题只提醒一次，提醒过的记在 `cache/mount-alerts.json`；自己写的内容过期不算问题，直接换新。
- 经面板的工具（条目上 `viaPanel`）合成一条 `panel-tools`，怎么跑、「外面能做什么」、开机自动启动面板见 [external](../external/README.md)。插件写了组、工具上还没写 `external` 的，条目标 `blocked: 'later'`（页面上「还没开放」）。
- 凭据 `mount/keys/<cli>.json` 在写指向之前先有（`readyKey`），配置里不再有那一条以后才删（`dropAgentKey`）：早删了，还留着的那一条会一直报错。
