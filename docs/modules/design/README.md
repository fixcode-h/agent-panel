# design：风格库、网页生图提供方与 UI 设计插件的入口

- 状态：documented
- 职责：风格库、网页生图提供方注册表（GPT 生图插件登记、UI 设计按 id 取用）、面板浏览器扩展（只做「允许嵌入」）、旧的 UI 设计地址跳转；UI 设计页本身在插件里
- 源码：`server/styles.ts`, `server/browser-ext-routes.ts`, `server/bridge.ts`, `server/image-gen/providers.ts`, `shared/style-types.ts`
- 入口：`server/image-gen/providers.ts`
- 关键词：UI 设计插件、风格库、浏览器扩展、网页生图提供方、允许嵌入
- 更新：2026-12-23

## 职责

- 面板没有单独的「设计模式」（2026-11-11 用户要求，插件接口 5 去掉了 `designModes` 和 `#/pdesign`）：侧栏顶上的模式切换只有 Agent、Chat 两个。UI 设计插件（fixcode-h/agent-plugins 的 `ui-design`，2026-11-11 以前是面板自带的）和 Blender 插件的模型设计一样，是插件整页（`#/plugin/ui-design/ui/<设计>/<子页>`），左边的项目列表由插件自己画（`PluginPage.split`）。ui-design 1.4.0（2026-11-17）起按项目启用（`activation: project`、`scope: 'project'`、`cover`），和表格、UE 一样在侧栏「项目工具」里打开、盖住会话侧栏；UI 项目记着所属的面板项目（`owner`），旧数据由插件启动时按 id、目录归一次。
- 旧地址：`#/design/<设计稿>/<子页>`（面板自带 UI 设计时）和 `#/pdesign/ui/<设计稿>/<子页>`（设计模式时）在 `App.tsx` 的 `parseHash` 里换成 `#/plugin/ui-design/ui/<设计稿>/<子页>`，地址栏同时改成新地址；对话里旧的 `design` 服务的工具名归 UI 设计插件显示（`shared/tool-names.ts`）。
- 生图只用一个插件（用户 2026-12-10）：面板自带的本机生图（ComfyUI）、Codex CLI 生图、ComfyUI 插件都删了；Gemini 网页生图从面板扩展搬进 GPT 生图插件。UI 设计只按「网页生图提供方」出图（GPT 生图插件登记 ChatGPT、Gemini 两个），面板设置里的 `imageGen` 删掉、原画还原门槛 `designRestore` 搬进 UI 设计插件的设置（迁移 0018）。
- 风格库：`/api/styles`（`server/styles.ts`，数据 `styles.json`，旧版的 `designs/_styles.json` 读得到就接着用），设置里管理，目前只有 UI 设计插件在用。设置里的「风格库」这一页只在有开着的插件声明要用风格库的开放模块时才列出来（清单的 `hostModules`，判断在 `web/src/components/settings/settings-sections.ts` 的 `PLUGIN_ONLY`，不按插件名写死）；没有时只是不显示，存过的风格还在。
- 浏览器扩展：`/api/designs/browser`（`server/browser-ext-routes.ts`，地址沿用以前挂在设计接口下的）。2.0.0（2026-12-10）起只做「允许嵌入」（面板网页页签嵌不让嵌的网站），每半分钟来 `/api/bridge/hello` 报到，面板据此显示连接状态、让它跟着面板升级自动重新加载；网页生图都在 GPT 生图插件的扩展里。
- 网页生图提供方注册表（2026-12-02，`server/image-gen/providers.ts`，开放给插件）：能在外部网页上出图的插件登记一个提供方（`registerImageProvider`，GPT 生图插件登记 `gpt-image`（ChatGPT 网页）和 `gemini`（Gemini 网页）两个），要出图的插件（UI 设计）按 id 取来调（`imageProvider`、`imageProviders`），不互相 import、也不各自再接一遍浏览器扩展。请求是「整段提示词 + 张数 + 要不要抠绿底 + 参考图」，提供方负责排队、并发和对话归属。
- 插件要用的面板模块按「开放模块」清单给（`shared/plugins/host-modules.json`）：风格库类型、浏览器扩展状态、网页生图提供方注册表等。

## UI 设计在哪

代码、单测、模块文档（数据流、关键文件、原画还原各期、回归记录）、UMG 导出格式和相关教训都搬到了插件仓库 fixcode-h/agent-plugins 的 `ui-design/`：模块文档是 `ui-design/docs/design-module.md`，导出格式 `ui-design/docs/umg-export.md`，教训 `ui-design/docs/lessons/`。设计稿数据从数据目录的 `designs/` 搬到 `plugin-data/ui-design/designs/`（插件第一次启用时搬）。
