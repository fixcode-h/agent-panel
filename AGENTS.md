# Agent 面板 · 开发约定

给在这个仓库里工作的 AI 编码助手（Codex、Claude Code、Command Code 等）和开发者看。`CLAUDE.md` 只是引用本文件，规则只改这一份。

这份文件每次对话都会读，只放所有改动都适用的规则；具体领域的做法在下面「文档地图」里，用到再读。

## 开工前

1. **切到 `dev`**：`git switch dev`（本地没有就 `git switch -c dev origin/dev`），`git status --short --branch` 确认在 `dev` 上再动手。
2. **查教训**：想好要改哪些文件，跑 `node scripts/lessons.mjs <文件...>`，列出和这些文件相关的踩坑记录（一条一行：编号、标题、规则的第一句）；和这次改动沾边的，再 `node scripts/lessons.mjs <编号...>` 看全文。
3. **读专题文档**：按下面的文档地图，只读这次用得上的。

## 项目

本机运行的网页控制台，按项目调度本机的编码 CLI（Claude Code、Codex、Command Code、Pi），按工作流的流程图执行。

- 全部 TypeScript，不用 Python：前端 `web/`（React 19 + Vite + Tailwind v4 + Radix UI + @xyflow/react），
  服务端 `server/`（Hono，只监听 127.0.0.1），前后端共用的结构和逻辑在 `shared/`（zod schema、流程图、执行引擎）。
- 用户数据是数据目录（默认 `~/.agent-panel`）下的 JSON 文件。
- 界面检查（`node scripts/ui-check.mjs`）起真服务端和假 CLI（`scripts/fake-cli`）、用正式版前端跑；预置数据在 `scripts/ui/seed/`。以前浏览器里模拟后端的在线演示已删（2026-12-18）。
- 自带 Skill 在 `skills/`，内置角色和工作流模板在 `shared/builtin/`，浏览器扩展在 `extension/`。
- 插件仓库 `fixcode-h/agent-plugins` 是挂在 `plugins/` 的 git 子仓库（`git submodule update --init plugins`）：插件代码在里面按插件仓库的 AGENTS.md 改、在里面提交推送，面板这边只在需要时提交子仓库指针。面板的 lint、单测、出包都不碰 `plugins/`，包里不能有插件代码（`scripts/package.mjs` 会检查）。

## 硬规则

- **先找能共用的，没有就做成能共用的**（用户 2026-11-23）：开发需求前先查已有的共用能力——`docs/MODULE-MAP.md`、开放给插件的模块（`shared/plugins/host-modules.json`）、`web/src/components/ui/`、插件 SDK（`server/plugins/sdk.ts`、`web/src/plugins/sdk.ts`）——有就直接用，不另写一份，也不照着抄一份改改。没有时按「接口 + 注册表」做在所属模块里：只有一个页面或插件用的也写成能复用的形状；插件也会用到的放面板并开放给插件，不写死在某个插件里。版本管理、后台作业、缓存和文件监听、外部进程、本机偏好这些通用能力只走面板的统一入口。
- **CLI 的差异写进 CLI 定义**（`shared/clis.ts`、`shared/clis/*.json`），代码按定义里的字段走，不按 CLI 的名字写分支（`scripts/rules-check.mjs` 会拦）。
- **界面文案用 `t('中文原文')`**，英文同一个提交写进 `shared/locales/en/`；漏翻 `npm run typecheck` 会失败。发给 Agent 的提示词、注释、样例数据不翻译。
- **界面参考 Claude Code 的风格，视觉质量很重要**。界面细则见 `docs/lessons/ui.md`。
- **新界面和效果图都跟随项目现有的整体 UI 风格**：只用 `web/src/components/ui/` 的共用组件和 `web/src/index.css` 的主题变量、字号角色、圆角阶梯，不自造配色和控件；画效果图也照这套变量和现有页面的样子画，效果图只当布局参考，实现以项目风格为准。
- **碰到文件行数上限就按功能拆成小文件**（`scripts/file-caps.json`，`npm run lint` 会拦）：把职责完整的一块挪进新文件，原文件只留调用；不删注释、不合并行凑数。细则见 `docs/lessons/file-caps.md`。
- **代码结构只许变好**（`scripts/structure-check.mjs`，`npm run lint` 会拦，基线在 `scripts/structure-caps.json`）：
  - 函数不超过 300 行，已有的长函数不许再变长；拆函数时把共享的变量放进显式的上下文对象传进去，不写大闭包。
  - `server/`、`shared/`、`web/src/lib/` 顶层不再加文件，新文件放进所属模块的子目录。
  - Task 上只放要存盘的数据：运行时状态不加成字段，某个功能专属的字段收进这个功能的子对象。界面上的对话状态只从 `convState` 派生。
  - 一类事只走一个入口：git 走 `server/exec/git.ts`，面板工具一个工具一个文件，不在用的地方另写一份包装。
  - 改对话记录用 `store.edit(id, (task) => ({ 要改的字段 }))` 只提交改动，不再把整份任务传给 `store.update`。
  - 改数据格式写一次性迁移，不加 `z.preprocess` 读时迁移。
  - 新接口在 `shared/` 写 zod 契约。
  - 前端要实时数据用推送，不加轮询。
  - 变好了跑 `node scripts/structure-check.mjs --update` 收紧基线；不许手改基线放宽，也不许换写法绕开检查。细则见 `docs/lessons/structure.md`。
- **MCP 工具不随手加**（ADR 0067）：加工具前先过准入四问（CLI 自带工具做不到、并不进已有工具、Agent 拿得到结果、说得清什么时候用）；定义不设字数上限（用户 2026-11-30），说明只写 Agent 用得上的；返回默认不超过 4000 字，日志和长内容写文件只回路径。面板工具的个数上限由 `server/panel-tools/registry.test.ts` 核对。调用过程照第 5 节：一分钟内能等到的在工具里等到再返回、不让 Agent 轮询，不变的情况不每次重复提示，错误写清下一步怎么调。
- 注释用中文，写「为什么」。`useEffect` 故意少写依赖时，在依赖数组上一行写明原因再加 `// oxlint-disable-next-line react-hooks/exhaustive-deps`。
- Agent 执行出的错误一律显示给用户，不悄悄重试。
- **不按模型回复的文字判断状态**：做没做完、通没通过、卡没卡住，都只看工具调用（`set_plan`、`submit_*`）和面板状态；钩子输入里的回复文字转发前就丢掉（ADR 0041、0049，`scripts/rules-check.mjs` 第 19、19b 条会拦）。
- **凭据不进仓库**：密码、令牌、API key 只放本机数据目录（默认 `~/.agent-panel`）或环境变量，不写进代码、测试、fixtures、文档和提交说明；示例只用 `sk-xxxx`、`your-api-key` 这类占位符。`npm run lint` 会跑 `scripts/secret-check.mjs` 扫描全仓和暂存区，发现疑似真实 key 直接失败；确实要保留的行在结尾加 `secret-check-ok` 并写明原因。
- **临时文件只放项目根的 `.tmp/`（已在 `.gitignore` 忽略）或系统临时目录**：不要写到盘符根目录（如 `F:/tmp`）、其他项目目录或用户数据目录；用完清理，别留在仓库里。
- **贡献流程与漏洞报告**：怎么提改动、跑哪些检查见 [CONTRIBUTING.md](CONTRIBUTING.md)；安全问题按 [SECURITY.md](SECURITY.md) 私下报告，不开公开 Issue。
- **模块文档**：模块说明只放 `docs/modules/<模块>/README.md`（Bug 记录在同目录 `bugs/<bug-id>.md`，只记用户报的 Bug，开发和评审中自己发现的问题不写）。**`docs/modules/<模块>/bugs.md` 是生成物，不要手工编辑**：只写 `bugs/<bug-id>.md` 的元数据头（状态 / 症状 / 入口 / 根因类型 / 关键词），再跑 `npm run docs:bugs` 重写索引；这样多个子对话并行收尾时各自新增一个文件，不会都改同一张表末尾而反复冲突。调研某个模块时先查 `docs/MODULE-MAP.md` 和对应模块文档，有就先读再查；结论回写模块文档，已有就合并不覆盖，模块在代码里没了就删目录。**`docs/MODULE-MAP.md` 的模块表也是生成物**：改模块 README 开头的元数据头（状态 / 职责 / 源码 / 入口 / 关键词），再跑 `npm run docs:modules`（ADR 0048）。细则见 [skills/docs/project-documentation](skills/docs/project-documentation/SKILL.md)。

## 文档地图

| 要做的事                                     | 先读                                                                                   |
| -------------------------------------------- | -------------------------------------------------------------------------------------- |
| 文档入口、快速开始、文档索引                 | [docs/README.md](docs/README.md)                                                       |
| 改动该放哪个模块、模块之间怎么依赖           | [docs/MODULE-MAP.md](docs/MODULE-MAP.md)，模块细则在 `docs/modules/`                   |
| 模块文档的先读、合并与删除                   | [skills/docs/project-documentation](skills/docs/project-documentation/SKILL.md)        |
| 接新 CLI、改参数 / 输出解析 / 思考强度 / API | [docs/cli-config.md](docs/cli-config.md)（开头有接入检查清单）                         |
| 模型的上下文、最大输出、强度                 | [docs/model-catalog.md](docs/model-catalog.md)                                         |
| 增删合并内置角色或工作流                     | [docs/agent-catalog.md](docs/agent-catalog.md)（判定标准）                             |
| 测试步骤、角色参数、子对话隔离和合并编译     | [docs/agent-test-steps.md](docs/agent-test-steps.md)                                   |
| 自带 Skill                                   | [skills/README.md](skills/README.md)                                                   |
| CLI 输出样本                                 | [server/exec/fixtures/README.md](server/exec/fixtures/README.md)                       |
| 新代码放哪、结构检查报错怎么改               | [docs/lessons/structure.md](docs/lessons/structure.md)                                 |
| 踩过的坑、怎么记新的                         | [docs/lessons/README.md](docs/lessons/README.md)，平时用 `node scripts/lessons.mjs` 取 |
| 写架构决策、查为什么这么定（ADR）            | [docs/adr/README.md](docs/adr/README.md)（什么时候写、命名和正文各节）                 |

## 常用命令

```bash
npm run dev          # 前端 :5173 + 后端 :8787
npm run typecheck    # 类型检查 + 漏翻检查
npm run lint         # oxlint、Prettier 格式检查、规则检查（scripts/rules-check.mjs）
npm run test:unit    # 单元测试和 CLI 输出解析测试（全量）
npm run test:affected # 按影响面只跑受本次改动影响的单测（含间接依赖，见 docs/agent-test-steps.md）
npm run test:failed  # 只复测上一次还失败的单测文件（e2e / 界面检查加 --failed）；完整输出在 logs/tests/
npm run test:e2e     # 端到端测试（用 scripts/fake-cli 模拟各个 CLI）
npm run test:e2e:wsl # 同上，在 WSL 里跑（Windows 开发机上用这个）
npm run test:real-cli # 真的 Claude Code / Codex 接本地假接口，核对面板依据的上游事实（不花钱；没装加 -- --install pinned）
npm run test:p4      # 在本机临时起的真 P4 服务器上跑 P4 的单测和端到端（没装 p4d 加 -- --install；改了 P4 相关代码时跑）
node scripts/ui-check.mjs   # 界面检查：自己构建正式版前端，起真服务端 + 假 CLI，分片在 scripts/ui/ 并行跑，截图在 ui-shots/
npm run build        # 正式版前端
npm run package      # 出包到 release/
npm run format       # 格式化（配置在 config/.prettierrc.json；只格式化某个文件：npx prettier --write --config config/.prettierrc.json --ignore-path .gitignore --ignore-path config/.prettierignore <文件>）
```

在 Windows 上测试时，端到端测试放到本机的 WSL（Ubuntu 24.04）里运行，不在 Windows 本机直接跑。

## 提交前

以前反复返工的几件事，提交前过一遍：

1. `git status --short` 看清楚要提交的文件：新文件都 add 了，测试或 CLI 留下的临时输出没混进来。
2. 本地只跑受影响的测试，全量交给 CI（推到 `dev` 每次都会跑全量单测、e2e 和界面检查）：`npm run typecheck && npm run lint && npm run test:affected`（改动已提交时加 `-- --since <开工时的提交>`）。格式问题 `npm run format` 改掉，别留给下一个提交。
   - `test:affected` 按 import 依赖算影响面：动到高风险区或影响面过宽时它自己会改跑全量单测，按它的结论来，不自己缩回增量；它列出的界面分片和「必须跑 e2e」也要照跑。
   - 不主动跑全量 `test:unit` / `test:e2e` / `ui-check`；推送后 CI 失败时，用 `npm run test:failed`、`npm run test:e2e -- --failed`、`node scripts/ui-check.mjs <分片>` 只复测失败的部分。
3. 改了提示词或文案，搜一下测试里有没有断言原句。
4. `node scripts/lessons.mjs` 列出这次改动的相关教训，逐条对一遍，拿不准的按编号看全文。

## 被纠正之后

用户纠正了做法、或者你在修之前（自己或别的 AI）改出来的问题时，在同一个提交里把教训写进 `docs/lessons/` 对应的分片：
写成下次能直接照做的通用规则，附上起因的提交号。能写成检查的，加进 `scripts/rules-check.mjs` 或测试，文档里只留一行指针。
格式和取舍见 [docs/lessons/README.md](docs/lessons/README.md)。

## 分支与发布

- **开发前必须先切换到 `dev` 分支**：开始任何代码、文档或配置改动之前，先跑 `git switch dev`（本地没有就用 `git switch -c dev origin/dev`），确认 `git status --short --branch` 显示在 `dev` 上再动手。
- **禁止在 `main` 上直接开发**：不在 `main` 上改文件、提交或推送，包括小改动、文档修改和临时调试。误留在 `main` 时先切回 `dev`，不要在 `main` 上先改完再搬。
- 如果在 `main` 上发现未提交改动，先确认这些改动是谁的、要不要带走；不要用 `git checkout .`、`git reset --hard` 或覆盖式 stash 把它们清掉。
- **所有开发都在 `dev` 分支上进行**，提交并推送到 `dev`。多个助手可能同时往 `dev` 推，推送前先 `git fetch origin dev && git merge origin/dev`。**禁止 rebase**（含 `git pull --rebase`），除非用户明确要求。
- **收尾默认推送 `dev` 并合并到主干**：开发完成、验证通过后推送 `dev`；推送成功后用 GitHub CLI 建 PR（`gh pr create --base main --head dev`，已有 PR 就复用），等 PR 上的检查通过后普通合并（`gh pr merge <PR> --merge`）。PR 冲突、检查失败或分支保护拦截时停下来报告，不 `--admin`、不绕过检查、不直接往 `main` 推。项目设置「推送到远端」选了不推送时不推送、也不合并。
- 推送到 `dev` 运行「检查」（`.github/workflows/ci.yml`）：类型检查、代码检查、解析测试、端到端测试、构建、界面检查；`dev` → `main` 的 PR 不再重跑，PR 上显示的就是推送 `dev` 时那次检查的结果（同一个提交）；「出包」（`.github/workflows/release.yml`）每天早上把 `main` 上攒的改动出成一版，内容和 `dev` 上已通过检查的提交一样时直接出包，否则先跑同样的检查。
  - 推送到 `dev`：**只检查，不出包**，不会出现出包的步骤。
  - 合并到 `main`：**默认不马上出包**，攒到第二天早上（北京时间 7:37）一起出（用户 2026-12-23）。用户说了现在就要用、或者线上版本的主流程坏了要赶紧修，才「立即发」：合并时在说明里写 `[立即发]`（`gh pr merge <PR> --merge --body '[立即发] 原因'`），或者在 Actions 页手动运行「出包」。普通改动不要自己标立即发。早上那次 GitHub 没触发时，9:07 以后的第一次合并会自动补出，不用管
  - 出包：检查通过后发布正式版（Latest）到 GitHub Releases，标签 `v<主>.<次>.<修订号>`，修订号每发一版 +1（`scripts/next-version.mjs`），提升次版本号后从 0 重新数
  - 包由 `scripts/package.mjs` 生成：正式版前端 + 打成单文件的服务端 `server.mjs` + 启动脚本，解压后只需要 Node.js 22+。
  - 主、次版本号取 `package.json` 的 `version`；有较大的功能变化时提升次版本号。
- 只推送到 `fixcode-h/agent-panel`。

## 提交说明（会写进 Release 的更新说明）

Release 的说明由 `scripts/release-notes.mjs` 从上一个同类版本以来的提交里整理，格式参照常见的「新功能 / 改进与调整 / Bug 修复 / 依赖升级 / 下载」。
提交说明的标题概括这次改动，正文每条改动一行，用下面的前缀分类，写成「标题 — 说明」，标题会加粗：

```
流程图支持拖线新建节点，修复设置弹窗闪动

新功能：拖线新建节点 — 从节点拖线到空白处松手，弹出菜单新建节点并自动连上
修复：设置弹窗打开位置 — 打开时不再先出现在左上角再跳到中间
改进：下拉框样式 — 所有下拉框换成跟随主题的列表
```

- 前缀：`新功能：`、`改进：`、`修复：`、`依赖：`。依赖版本变化会从 `package.json` 自动整理，一般不用手写。
- 没有前缀的提交，标题会作为一条「改进与调整」。
- 用户感受不到的改动（重构、开发文档、教训、测试、格式、误提交的临时文件）标题以 `内部：` 开头，列在更新说明最后的「内部改进」小节（用户 2026-12-18 要求列出来，不再丢掉）：
  标题是 `内部：` 时只取标题，所以标题要写成用户读得懂的一句话（例如「内部：界面检查改跑真服务端，偶尔失败的问题修掉了」），细节写在正文里不加前缀；
  同一个提交里还有用户能感受到的改动时，那几行照常写前缀，正文里 `内部：` 开头的行各成一条内部改进。
- 说明写给用户看：讲用户能感受到的变化，不写内部实现细节。
