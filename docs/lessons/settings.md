---
paths: server/tasks/**, shared/test-steps.ts, shared/test-steps.test.ts, web/src/components/projects/**, docs/agent-test-steps.md, scripts/e2e/12-parent-tests.mjs, scripts/ui/07-projects.mjs, shared/setting-fields/**, shared/settings-schema.ts, web/src/components/settings/general-draft.ts, web/src/components/settings/settings-value.ts, web/src/components/settings/**, web/src/lib/data-load/settings.ts, web/src/lib/data-load/language.ts, web/src/lib/data.tsx, server/settings.ts, server/routes/settings.ts, server/app-actions/settings.ts, server/secrets/**, server/mcp-store.ts, server/projects/mcp.ts, web/src/components/library/mcp/**
---

# 项目设置

## 项目设置类配置在执行点现读，不靠保存时同步、不在任务上长缓存

- 规则：任务上从项目拷来的字段（`Task.testSteps` 这类）只作项目被删、读不到时的兜底；用一个纯函数决定用哪份（`shared/test-steps.ts` 的 `currentTestSteps`），所有判断点都走它，不在每个点上各写一个「长度为 0 就用快照」的分支。判断 / 派发前用 `deps.projects.get` 现取一次，同一判断只用这一份；命令在 `background.start` 派发那一刻算定，一轮之内不重读。
- 规则：不要做成「保存项目设置时遍历改写跑着的对话」（那是同步机制），也不要把项目对象挂在任务上跨轮缓存。改这类语义时同提交同步 `docs/agent-test-steps.md` 的「项目设置对进行中的对话生效」、设置页那句说明和 `shared/locales/en/` 的英文，否则界面还在说「改了不影响进行中的对话」。
- 起因：用户报「项目设置里勾了禁止子对话执行，已经开始的子对话还是自己跑 e2e」（任务里存的是创建时的快照）；先按「策略位实时、内容仍快照」设计，用户纠正为「调用前先读配置判断怎么调用」。
- 防线：`shared/test-steps.test.ts` 的「项目设置以项目当前为准，任务快照只在读不到项目时兜底」；`scripts/e2e/12-parent-tests.mjs` 的「改项目设置立即生效」。

## 会被角色或后台改动的数据，弹窗打开时重新取

- 规则：会被角色或后台改动的数据（如项目教训）别只用页面缓存，弹窗打开时重新请求合进草稿，否则 `record_lesson` 记的教训在项目设置里看不到。
- 防线：人工。

## 弹窗外的 AI 会话记住结果该存到哪个对象

- 规则：关掉弹窗还在跑的 AI 会话（项目设置的 `AiSession`）要记下途中建好的对象（`projectId`），应用时打开那个对象；没保存的新建草稿暂存在弹窗外壳。不能靠重开空白的新建弹窗来应用，保存时会多建一个同名项目。
- 规则：几分钟后才执行的回调（初始化做完交回结果）里，「现在开着谁的设置」这类判断读每次渲染更新的 ref，不读发起时闭包里的值：那时开着的已经是别的项目，判断却永远成立，结果会填进别人的表单。
- 起因：新建项目时 AI 初始化 → 关掉设置 → 点「查看推荐并应用」，多出同名项目、目录也丢了（0e1df58 修复）。
- 起因：从项目首页补做初始化、期间打开别的项目的设置，推荐填进了那个项目（2026-12-26 评审「没初始化也能创建」时发现，同一个提交里修复）。
- 防线：`scripts/ui/07-projects.mjs` 新建项目那几段（关掉设置再应用、初始化还在跑就创建、别的项目没保存就应用、创建前换目录、补做时开着别的项目、途中删掉项目）；归属规则都在 `web/src/components/projects/settings/use-ai-session.ts`。

## 改了什么才编译、测试什么，不要「没命中就全跑」

- 规则：步骤按改动的文件类型筛，所有项目通用：改 C++ 才编 C++，只改 Lua 只跑 `luac -p`，只改配置、表格、资源、文档不编译。认得出类型的编译 / 语法检查命令没填 `appliesTo` 时按命令推断（`shared/test-steps.ts` 的 `commandGlobs`），`always` 也不例外；有改动清单但一条都没命中就不跑，只有清单取不到时才全跑。UE 编译申请（`submit_merge` 的 `build`、`request_build`）走同一份 `buildStepsFor`。
- 起因：用户 2026-10-31 纠正「只改了 Lua、配置也去编 UE 的 C++」——默认的 `nothingMatched → 跑全部` 兜底、没填适用改动的自建编译步骤、`build` 默认 true 三处都会触发。
- 防线：`shared/test-steps.test.ts` 的「改了什么才编译什么」。

## 「常规」页加一个数字项或开关，先在登记表里加一行

- 规则：一项一个输入框 / 开关的设置登记在 `shared/setting-fields/general.ts`（范围、默认值、给不给 AI 读写）。schema 里写 `字段: intSetting('字段')`，设置页草稿、输入校验、保存取值、AI 白名单都从登记推，不再各写一遍。设置页上那一行界面还是要自己加。
- 起因：2026-12-18 重构四期。以前加一个数字项要改 schema、`general-draft.ts`、`settings-value.ts`、`server/app-actions/settings.ts` 四处，范围写两遍。
- 防线：`shared/setting-fields/general.test.ts`；`settings-value.ts` 的 `SettingsForm`、`SettingsDraft` 类型（设置页管的字段都在里面，保存时照它算差）。

## 改设置只提交改的字段，不拿手上的整份存回去

- 规则：网页用 `useData().patchSettings({ 改的字段 })`，服务端用 `updateSettings((cur) => 新的)`（`server/settings.ts`）；不要先读一份、改一项、整份存回来（`saveSettings` 只给整份换掉用）。要去掉一个键写 `null`。规则和例子在 `shared/setting-fields/patch.ts` 开头。别的「一份大对象、好几处都能改」的数据也照这个思路：谁改哪项就只交哪项，合并在写的那一头拿最新的做。
- 规则：表单开着时别处改了数据，不要重建整个表单，也不要无视：没动过的项跟着变，正在改的留着（`web/src/components/settings/draft-sync.ts`）。要重新加载页面才能生效的（界面语言）也不自己重新加载，弹提示让用户点：没保存的弹窗会跟着没掉（a27cc87db 让别处改的设置马上推到每个页面以后，换语言会把另一页填到一半的项目设置冲掉）。
- 起因：10 处都是「页面手上的整份 + 自己的改动」一起提交，开着两个标签页时，旧的那一页随便存一项就把另一页刚改的改回去。为它打过五处补丁（`plugins` 单独保留、`browserLang` 沿用旧值、分区自己保存的字段沿用最新值、装完 CLI 单独取一次命令、Agent 改完设置重建窗口），每处只补一个字段。
- 防线：`server/routes/settings.test.ts`、`draft-sync.test.ts`、`scripts/ui/05f-settings-tabs.mjs`；接口契约里没有整份提交的那个。

## 停手就存的输入框，原文不在页面上时，敲几个字不能马上算「改了」

- 规则：自动保存的表单里，显示的是遮过的值（密钥末四位）的框，敲一两个字先留在框里，够长或离开才交出去，清空等于没动，删掉只走「清除」（`replacesSecret`、`ApiKeyField`）。以前框里有原文，误敲能删回来；换成遮过的之后同样的手误就是丢密钥。
- 规则：页面交回来的遮过的值要存成「页面上显示的那一个」，不能只按名字对：改名、对调时名字对上了但已经是另一把（`knownSecret`）。对不上的报错让用户重填，不悄悄当成没改。
- 规则：新做一处能填令牌的地方（MCP 工具的环境变量、请求头、启动参数、地址也是），一开始就在接口那一层遮：给页面的过 `maskSecret`，收回来的过 `knownValue` 换回原文，认哪些算密钥用 `server/secrets/fields.ts`；服务端自己用的那份不遮。列表里顺带给的配置原文（`raw`）、交给 AI 排查的上下文也要遮，并说明圆点不是配置写错了。
- 规则：遮完列表和编辑框还不算完：放一个独一无二的令牌，把页面收到的所有回应、推送和日志都搜一遍。报错原文、「没有响应」的提示、进程面板的命令行都带过完整的地址和参数。
- 起因：c243b57fd 把密钥改成只给末四位，框里误敲一个字停 400 毫秒就把存着的盖掉；环境变量 A 改名成已有的 B，存下来的还是 B 原来那把。
- 防线：`shared/setting-fields/secrets.test.ts`、`server/routes/settings.test.ts`、`server/mcp-library/page-secrets.test.ts`、`server/secrets/spots.test.ts`。

## 删掉一种模式后，留下的说明和列表按现在真做的事重新写

- 规则：页面上的话和列表是按几种模式一起写的，删掉其中一种时逐句对代码：哪句只在删掉的模式里成立，哪个列表列的是「删掉的模式会用到的」。列「会自动做什么」的列表和真正去做的那段代码用同一个判断函数，不各写一份条件。
- 起因：266d1ef0b 删掉查找改道后，「工具路由」写着「改完对得上的文件后面板自己跑检查」，下面却列着所有自建工具（导表、查端口也在内），真会自己跑的只有标了「校验」的只读工具。
- 防线：`server/tool-gateway/routes-state.test.ts`；判断只在 `shared/tool-gateway/verify/batch.ts` 的 `runsAfterEdit`。说明文字靠人工。
