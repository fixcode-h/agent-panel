# extension：浏览器扩展（允许嵌入）

- 状态：documented
- 职责：Chrome MV3 扩展：按站点允许面板的网页页签嵌入不让嵌入的网页；网页生图 2026-12-10 起全部在 GPT 生图插件的扩展里
- 源码：`extension/`
- 入口：`extension/manifest.json`
- 关键词：浏览器扩展、Chrome、允许嵌入、网页页签
- 更新：2026-12-10

## 职责

Chrome MV3 扩展，2.0.0 起只做「允许嵌入」。

**网页生图全部去掉了**：ChatGPT 1.7.0 起交给 GPT 生图插件（用户 2026-12-02）；Gemini 2.0.0（2026-12-10）也搬进 GPT 生图插件的扩展（用户定：生图只用一个插件）。
UI 设计等要出图的插件经网页生图提供方注册表 `server/image-gen/providers.ts` 用 GPT 生图插件登记的提供方。

- 后台 service worker：`extension/background.js`，每半分钟向面板 `/api/bridge/hello` 报到（带配对令牌 `pairing.json`），面板据此显示连接状态；面板自带的版本更新或用户点「刷新扩展」时自己重新加载。
- 弹出页：`extension/popup.html` + `extension/popup.js`：连接状态、面板端口、允许嵌入的站点列表。
- 允许嵌入（1.6.0 起，面板网页页签用）：弹出页里按站点加，加的时候用
  `chrome.permissions.request` 要这一个站点的权限（`optional_host_permissions`，不要全部网站）；`background.js` 的
  `syncEmbedRules` 按列表写 `declarativeNetRequest` 动态规则，只对「发起方是 127.0.0.1 / localhost 的子框架」去掉
  `X-Frame-Options` 和 `Content-Security-Policy`，直接打开这些网站不受影响。`extension/embed.js` 跑在面板页面上，
  把站点列表写到 `<html data-ap-embed-sites>`，面板据此对这些站点照样开 iframe（`web/src/lib/web-view/tabs.ts` 的 `extensionAllows`）。默认一个站点都没有。

## 入口

`extension/manifest.json`：权限 `storage`、`alarms`、`declarativeNetRequestWithHostAccess`
（没有站点权限时什么都改不了）；`host_permissions` 只有本机 `http://127.0.0.1/*`、`http://localhost/*`，允许嵌入的站点走
`optional_host_permissions`，用户加一个要一个。

## 依赖

浏览器（Chromium 系）和本机运行中的面板服务；不参与前端构建。

## 回归验证

- 改动后在浏览器里重新加载解压的扩展，弹出页显示「已连接到 Agent 面板」，加一个站点后面板网页页签能嵌入它。

## 待确认

- 目前没有自动检查覆盖扩展，只能人工验证（待确认）。
