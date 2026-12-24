# ADR 0098：插件可以对面板外的 Agent 开放 MCP 入口

状态：部分被替代（第 6 条的一键接入：能挂载的 Agent 2026-12-24 起改走 [ADR 0113](./0113-native-mount.md)） · 2026-12-06

- 关系：插件给对话的 MCP 工具见 [0059](./0059-plugin-system.md)；面板代理外部服务见 [0085](./0085-mcp-proxy-and-exposure.md)；工具规矩守 [0067](./0067-mcp-tool-rules.md)。
- 设计稿：项目文件 `designs/GPT生图多Agent接入-设计稿.md`。用户 2026-12-06 定：GPT 生图要让面板外的 Agent 也能同时用，每个接入方先拿唯一 ID；面板没开时也要能用。

## 背景

插件的 MCP 工具只通过「这一轮」的会话交给面板起的 CLI（`server/plugins/mcp.ts`，地址带一次性令牌，轮次结束就作废）。终端里直接开的 Claude Code、Codex 没有入口；GPT 生图的浏览器扩展又只能连一个主机，看起来就像被面板独占。插件要自己开服务，就得再写一份 JSON-RPC、会话、安全校验，而且每个插件写得不一样。

## 决策

1. **协议分发拆成共用的一份**：`server/plugins/mcp-endpoint/rpc.ts` 的 `mcpDispatch`（initialize / ping / tools/list / tools/call / 取消）和 `toolListEntry`（使用时机、intent、只读注解）。面板每轮的插件会话改用它，行为不变。
2. **面板外的入口**：`server/plugins/mcp-endpoint/http.ts` 的 `createMcpHttpEndpoint`，只用 Node 自带的 http（插件可能在面板进程外跑它）。插件在 initialize 时认人（`identify`，按插件自己发的凭据），发 `Mcp-Session-Id`，空闲 30 分钟作废，客户端按协议重新握手；每个请求都重新认人，撤销的凭据马上失效。只认本机 Host，有 Origin 必须是本机或浏览器扩展。带 progressToken 且接受事件流的调用用事件流回进度和心跳。插件可以声明「正在交接」，这期间新调用回 503。面板自己的对外入口（[ADR 0114](./0114-external-tools.md)）也用这一份，挂在面板端口上；在客户端弹窗问用户（`elicit.ts`）、先回编号的任务箱（`job-box.ts`）、stdio 转 HTTP（`stdio.ts`）跟着放进同一个目录，插件一样能用。
3. **装进面板外的 CLI**：`server/mcp-library/cli-entry.ts` 按 CLI 定义的 `mcpStore` 把条目写进 / 移出点名的 CLI 全局配置。插件不自己拼各 CLI 的配置格式。
4. **不重复**：这类条目在 env 里带 `AGENT_PANEL_PLUGIN_ENTRY=<插件 id>`。面板代理外部服务时跳过它；面板起的每个 CLI 带 `AGENT_PANEL_RUN=1`，条目的程序看到就不给工具（面板对话已经直接挂着同一套工具）。Codex 起本机 MCP 时会清空环境变量，条目里要写 `env_vars`，面板启动它时也用参数逐条关掉（`mcpStore.offArgs`）。
5. 四个模块都开放给插件（`shared/plugins/host-modules.json`）。
6. **统一的管理入口**（用户 2026-12-06「MCP 页提供手动安装」）：插件把「发凭据、撤销、列接入方」登记进 `server/mcp-library/external.ts`（`registerExternalMcp`），面板在设置 →「MCP」该插件的页上给出「在面板外使用」一节（`ExternalMcpSection`，插件自己的设置页也用它）：每个能管 MCP 配置的 CLI 一键接入 / 撤销，以及手动安装——一行安装命令（CLI 定义的 `mcpStore.manual` 模板）和配置文件片段（和面板写全局配置同一个写法），另给「其他 Agent」的通用 mcpServers 片段。Command Code 补上 `mcpStore`（`~/.commandcode/mcp.json`，类型字段叫 `transport`，见 `mcpStore.typeKey`）。
   - **2026-12-24 起**：CLI 定义里有 `mount` 的（Claude Code、Codex）不再给一键接入，在「挂载到 Agent」里勾，这一节只显示挂没挂和「去挂载」；凭据由挂载发（名字「{Agent} · 本机」），取消勾选、卸下时作废。以前一键接入写的旧条目还能用，挂载时换成新的、旧凭据作废。没有 `mount` 的（Pi、Command Code）照旧一键接入，手动安装不变。插件清单没写 `mount`（旧版插件）时挂载页上没有它，先用手动安装。

## 放弃的做法

- **地址挂在面板端口的插件路由下**（`/api/plugins/<id>/mcp`）：面板开了访问令牌时外部 CLI 进不来，面板没开时也没有这个地址。插件用自己的本机端口。（[ADR 0114](./0114-external-tools.md) 的入口在面板端口上，靠登记在令牌检查之前、自己认凭据，和面板没开时由转接程序答话解决这两件事；GPT 生图面板没开也要能出图，仍用自己的端口。）
- **每个插件自己写 JSON-RPC**：和第 1 条重复，安全校验各写各的。

## 风险

- 面板每轮插件会话改走共用分发，`server/plugins/mcp.test.ts` 覆盖原来的行为。
- 外部 CLI 等一次调用的时间有上限（2026-12-24 实测：挂载给 Codex 写的是 120 秒，到点发的取消和用户按 Esc 分不清；Claude Code 很长）：会长时间等待的工具要在一分钟内返回，没做完的交回任务号让 Agent 再取（照 0067 第 5 节）。
