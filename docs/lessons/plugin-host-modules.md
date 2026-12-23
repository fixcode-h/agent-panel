---
paths: shared/plugins/host-modules.json, shared/plugins/host-modules-removed.json, server/image.ts, server/exec/invoke.ts, shared/assist.ts, shared/cli-spec.ts, server/mcp-catalog/**
---

# 插件开放模块的导出

## host-modules.json 里列的模块，导出就是插件的接口，不当「转手导出」删

- 规则：清理「拆走后照旧导出」的转出时，先查 `shared/plugins/host-modules.json`：列在里面的模块被插件仓库（fixcode-h/agent-plugins）直接 import，它的导出形状就是插件接口，转出也要留着，并在那几行写明是给插件的。
- 起因：65f4874 删了 `server/image.ts` 转出的 `crop`、`resize`、`Img` 等，UI 设计插件编不过，PR #284 的 CI `plugins` 检查红了。
- 防线：CI 的 `plugins` 检查（用当前面板代码跑插件仓库的类型检查和单测）。

## 清单字段不分组时，别按另一个列表逐项展开

- 规则：插件清单里的 `toolNames`（工具名 → 显示名）不分 MCP 服务；按 `mcpServers` 逐个展示时，不能每个服务都塞一遍全部工具。不知道归属就合成一块列一次。
- 起因：设置 → MCP 的旧插件兜底（`server/mcp-catalog/plugins.ts` 的 `legacyServers`）把 Blender 的 8 个工具列了两遍（提交见 docs/modules/plugins/bugs/mcp-legacy-tools-twice.md）。
- 防线：`server/mcp-catalog/catalog.test.ts`「旧插件」一条。

## 开放一个模块只改清单，两张表是生成的

- 规则：要给插件开放一个面板模块，只在 `shared/plugins/host-modules.json` 加一行，然后跑 `npm run gen:host-modules`。`web/src/plugins/host-modules.ts` 和 `server/plugins/host-modules.ts` 是生成物，不手改。插件仓库 `sdk/host-modules.json` 的副本照旧要同步。
- 起因：2026-12-18 重构四期。以前清单和两张「路径 → 模块」表三处手写，靠单测对账，加模块时常漏一处。
- 防线：`npm run lint` 里的 `node scripts/gen-host-modules.mjs --check`；`server/plugins/host-modules.test.ts`。

## 去掉一个开放模块：先看插件仓库还用不用，去掉的记录别删

- 规则：从 `host-modules.json` 删一行后照样跑 `npm run gen:host-modules`，它会把删掉的键记进 `shared/plugins/host-modules-removed.json`，一起提交。用户手上的旧版插件靠这份记录被认成「插件太旧，升级插件」；没有它只能说「可能是面板旧，也可能是插件旧」。写不兼容的提示前先想清楚是哪一边旧，分不清就两边都说。
- 起因：2026-12 去掉了一批开放模块，还在用它们的旧插件被拒绝加载时写的是「需要更新的面板」，方向反了，卡片上又只有「删除」（架构调整 A7）。
- 防线：`npm run lint` 里的 `node scripts/gen-host-modules.mjs --check`；`shared/plugins/host-modules-check.test.ts`、`server/plugins/broken.test.ts`。
