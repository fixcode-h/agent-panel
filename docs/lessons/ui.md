---
paths: web/src/**, shared/i18n.ts, shared/locales/**, shared/task.ts
---

# 界面通用：文案、命名和状态判定

只放所有界面代码都适用的规则；只和某个模块有关的放进对应分片（输入框 [composer.md](./composer.md)、对话消息 [messages.md](./messages.md)、视觉 [visual.md](./visual.md)、界面检查 [ui-check.md](./ui-check.md)、提示 [toast.md](./toast.md)、滚动条 [scrollbar.md](./scrollbar.md)）。

## 文案、命名和控件的写法

- 规则：界面文案（含服务端返回给界面的报错）都走 `t()`，英文写进 `shared/locales/en/`；提示词、注释、演示数据不翻。
- 规则：字号用 `index.css` `@theme` 里的字号角色（`text-caption` / `text-body` / `text-prose`…），不手写 `text-[…rem]`；圆角用 `rounded-sm/lg/xl/2xl/3xl` 五级阶梯，不手写 5px 以上的 `rounded-[…]`（原来散着 20 多种字号、十几种圆角，相邻差半像素，由 `scripts/rules-check.mjs` 第 6c 条拦）。字体用 `--app-sans` / `--app-mono`；基础样式放 `@layer base`；单个字形难看用 `@font-face` + `unicode-range` 只换它（`web/src/maple-mono.css`）。
- 规则：配置出来的 Agent（角色设定 + CLI + 模型）界面写「角色」（2dbcf97），编码工具本身（Claude Code、Pi…）写「Agent」，如「默认 Agent」；产品名和开发者说明写 CLI，代码里的类型名、变量名不改。
- 规则：不列「默认」「自动」，直接预选并标「（默认）」；思考强度写 `english · 中文`，只列当前模型支持的档位、按 CLI 顺序，不支持的值用 `effortValue` 取最接近的；停用/没装的 CLI 不出现；叫「Codex」不叫「Codex CLI」。
- 起因：v0.18 思考强度排序被指出（medium 排在 off 前）；「默认 CLI」改名 Agent。
- 防线：`npm run typecheck`（`scripts/i18n-check.mjs`）、`web/src/lib/cli-style.test.ts`；改了布局、弹窗、列表跑 `scripts/ui-check.mjs`，到 `ui-shots/` 看深浅两套主题。

## 一个状态只允许一处判定：childIcon、working 和橙点

- 规则：子对话/任务展示只读 `shared/task.ts` 的 `childIcon(entry)`，`childStage`、`childRunning` 都从它派生，`TaskStatusIcon` 传 `icon={childIcon(c)}`，不按 `status + working` 各算；侧栏橙点读 `liveDot` / `liveDoneDot`（shared/live/task-live.ts，完成、非当前打开才画），不和转圈共存。
- 规则：对话停在「等待你的下一条消息」时 `status` 仍是 `running`，合并、删除、切分支、AI 分析、回复完才显示的卡片都看 `task.working`；服务端用 `live.get(id)?.task.working`，不用 `live.has(id)`。
- 起因：分组、图标、计数、标题 `(n)` 各算一套，已完成不显示对勾、已解决画成暂停；独立分支条和 AI 分析菜单按 `status` 判断，做完的没有合并按钮；橙点不看状态，和转圈同在一行。
- 防线：`shared/tasks/stage.test.ts` 的一致性用例、`web/src/lib/title-count.test.ts`、`scripts/e2e.mjs`、`scripts/rules-check.mjs`。

## 状态胶囊只显示累计执行时长，等什么放进提示

- 规则：对话页页签条右端的胶囊只显示 `taskDuration(task)` 的累计执行时长（运行中、等结果都一样），不按「最后一条用户消息」计时，也不切成「子对话执行中」；在等什么（`taskWaitText`）放进 `title` 和胶囊内的读屏说明——可见时长加 `aria-hidden`、说明用 `sr-only` 文本，不要给没有 role 的 `span` 加 `aria-label`（generic 不允许命名，读屏多半忽略）。等你处理（needs）保留琥珀提示，时长放提示里。显示口径写在 `web/src/components/tasks/head-status.ts` 的 `headStatus`，组件只按它画。
- 起因：用户 2026-11-02 报「这个运行时间有问题」，截图「运行中 · 0:23」，实际这条对话已累计约 18 分钟——每发一句用户消息就从头计时；等子对话 / 后台命令时时间又被状态文字顶掉。
- 防线：`web/src/components/tasks/head-status.test.ts`（等子对话只显示时长、运行中按累计段相加、needs 保留琥珀）；`scripts/ui/02-task.mjs` 断言等子对话时胶囊文字是 `m:ss`、悬停提示和读屏说明里写着在等什么。

## 背景块不能和外层背景的边重合

- 规则：有底色的块（Card、预览框、编辑器、浮在底部的操作条）放进另一块有底色的区域里，四周都要离外层的边留 `--surface-inset`（16px）。`Card` 自带 `data-surface`，设置卡（`.settings-card`）会给它上下补边距；自己写的有底色块要标 `data-surface=""`。吸底浮条用 `bottom-4` 这类偏移，不贴窗口底边；行内卡片宽度不超过所在行（`max-w-[min(…,100%)]`）。
- 检查：界面检查每一步都会跑 `scripts/ui/harness.mjs` 的 `nestedEdgeProblems`，一两条边重合就报（三条边是铺满的标题栏，四条是包裹层，页签、画布节点不算）。
- 起因：用户 2026-10-31 指出外观→字体的预览卡贴着设置卡底边，要求所有背景统一留边距。

## 弹窗挂在任务页顶层，不挂在会重挂的行里

- 规则：运行区、工具行、子对话行这类会跟着一轮输出、子任务结果重挂或收进折叠的行，打开的弹窗不能用行自己的 state 渲染，要交给任务页顶层（`PaneNav` 里的 `job`、`diagnosis`，见 `web/src/components/tasks/diagnosis-window.tsx`）；弹窗只由用户关。自动弹的不顶掉别的对话已经开着的弹窗。
- 起因：用户 2026-11-05 报诊断报告弹窗在对话输出完、子任务做完时被自动关掉——弹窗挂在运行区的「诊断报告」行和交报告那一行里，行一卸载就跟着没了（后台命令窗口早先因同样原因挪到了顶层）。
- 防线：人工（`scripts/ui/02b-subagent.mjs` 只覆盖弹出和手动关闭）。

## Field 外层是 label，点空白会转给第一个控件

- 规则：`Field` 渲染成 `<label>`，浏览器会把 label 里空白处、说明文字上的点击转给里面第一个可交互元素。一个 Field 里放好几个控件（带删除按钮的 chip + 下拉）时，第一个往往是删除按钮。共用 `Field` 已经拦住（`web/src/components/ui/input.tsx` 的 `guardLabelClick`：只有点标题才转，多控件时只聚焦），自己写 `<label>` 包多个控件时也要照这样拦，或者外层改用 `div`。
- 起因：用户 2026-11-24 报 GM「参数关联表格」弹窗里点「加一列」右边的空白，刚加的辅助描述列被删掉。
- 防线：人工。

## 弹窗里的表单要拦住 submit 冒泡

- 规则：React 的合成事件按组件树冒泡，传送门（Radix 弹窗）里的 `<form>` 提交也会冒到外面组件里的 `<form onSubmit>`。会在别的表单里打开的弹窗（目录浏览、选择器），自己的 `onSubmit` 除了 `preventDefault` 还要 `stopPropagation`。
- 起因：2026-12-02 做 cherry-pick 多个目标时实测发现，项目设置里点「浏览」、在路径框里回车跳目录，会连带提交项目设置（保存并关掉设置弹窗）；修在 `DirBrowser`。
- 防线：人工。

## 共用确认框不会自己关，onConfirm 里要关

- 规则：`ConfirmDialog` 只管等 `onConfirm` 跑完，不替调用方关弹窗。`onConfirm` 里先把控制它的状态关掉（`setOpen(false)`）再做事；只在失败路径才出现的确认框（冲突、覆盖）也要真的走到那条路径点一遍。
- 起因：2026-12-18 界面检查迁到真服务端时发现，学到经验卡片「撤回这次合并」遇到 409 弹出的确认框点「撤回」后撤回成功、弹窗不关；演示后端从不回 409，这条路径一直没点到。修在 `LearnedCard`。
- 防线：`scripts/ui/02e-learned.mjs`（真服务端，停用再恢复后撤回合并）。

## 读文件内容的 effect，依赖里要有「内容什么时候变」

- 规则：组件在 `useEffect` 里读一份会被别的操作改掉的内容（包里的 CHANGELOG、配置文件）时，依赖数组里除了「读哪一份」还要有「它变没变」的那个输入（版本号、更新前的版本）；只按名字做依赖，操作完组件还在，就一直显示操作前读到的旧内容。
- 起因：2026-12-18 界面检查迁到真服务端时发现，Pi 插件先点开「更新说明」再点「更新」，更新成功后写着「没有比 2.7.1 新的更新说明」：`PackageChangelog` 只按 `source` 重新读，更新后来源没变。演示后端每次都回全部版本的说明，所以没测出来。修在 `PackageChangelog.tsx`（依赖加上 `from`）。
- 防线：`scripts/ui/06-settings-agent.mjs`（真服务端，假 `pi update` 真的换掉包里的 CHANGELOG）。

## 会变成输入框卡片的文件名里不能有方括号

- 规则：输入框里的卡片是文字里的标记 `[类型:名字]`。面板自己生成、之后会被粘回输入框的文件（「复制对话」的转录文件、存下的引用）起名时把 `[`、`]` 去掉；名字来自对话标题、用户消息这类不受控的文字时尤其要注意，第一句带附件的对话标题里就有 `[图片:x.png]`。
- 起因：2026-12-18 界面检查迁到真服务端时发现，第一句带图片的对话点「复制对话」再粘回输入框，落成一段路径文字、不是会话卡片：转录文件名取自标题，名字里的 `]` 把卡片标记截断了。演示后端的标题是固定的，没有方括号。修在 `server/tasks/read-routes.ts`。
- 防线：`scripts/ui/01-composer.mjs`（真服务端，先发图片消息再复制对话、粘贴成卡片）。

## 按钮看实测状态，不看面板自己记下的记录；已授权的不再要同类凭据

- 规则：「部署 / 重新部署」「能不能启动」这类按钮按实际查到的状态决定（登录服务器现查、本机进程状态），面板配置里记的「部署过」只当查不到时的兜底；还没查到、查不到时不给会误导的按钮。两头独立的东西（本机客户端、远端服务）互不卡对方的启停，另一头没好只提示、不禁用。
- 规则：「账号授权」里已经登录的服务（阿里云 CLI 等），工具页直接用它，不再摊开 AccessKey 这类同类凭据让用户填；手填的凭据只当没登录时的备用，收在折叠条里。
- 起因：用户 2026-12-22 报远程桌面（frp）：服务器上已经装好 frps 还显示「部署到服务器」，本机「启动」是灰的、非得重新部署一次才能启动（1c0b101 只在有部署记录时才去查 frps、本机启动要求先部署）；又指出阿里云 CLI 登录了还要填 AccessKey 不合理。
- 防线：`scripts/ui/14-frp.mjs`（没部署也能启动本机、查不到时不显示「没部署」和部署按钮、CLI 没登录时先引导登录且 AccessKey 收着）。

## 截断输出前看清要读的在哪一头；解析不全不当成「没有」

- 规则：远程命令、子进程的输出为了省内存截断时，先看要解析的内容在开头还是结尾：报错在结尾的留尾巴，状态键值在开头的要么全留、要么把键值放到最后输出。解析时缺了必有的那一行（如 `BIN=`）当成「查不到 / 输出不完整」，不能当成「没有」，更不能据此改存盘的记录。
- 起因：0956d48 的 frps 状态查询共用 `run()` 的「只留最后 8000 字」，40 行 journalctl 一长就把开头的 `BIN=` / `VER=` 截掉，服务器装着 frps 被判成没装、清掉了部署记录、又显示「部署到服务器」（用户 2026-12-22 第二次报）。
- 防线：`server/tools/frp/frp.test.ts` 的 frps 状态用例（开头被截掉时报「不完整」而不是没装）。

## 整页的工具铺满屏幕，不写死最大宽度

- 规则：占一整页的界面（小工具、编辑器、列表 + 详情）不给内容写 `max-w`，也不把几张卡片堆在左边：宽屏多出来的地方分给分栏（`SplitPanes`）、列表和日志，标题和栏自己决定滚动。要限宽的只有大段正文。做完用 2060 宽的窗口看一眼右边和底边有没有空着。
- 起因：用户 2026-12-22：「整体小工具页面的 UI 全部设计，填充整个屏幕，目前右边很大的空位置」「UI 也太丑了吧」。三个小工具的内容都写了 `max-w-[1320px]`，在 2376px 宽的窗口里右边空了近一半。
- 防线：`scripts/ui/16-tools.mjs`（每个登记的工具都要顶到窗口右边和底边）。
