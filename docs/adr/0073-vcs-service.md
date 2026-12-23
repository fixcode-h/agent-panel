# ADR 0073：版本管理服务（判断、运行、签出规则只有一份）

状态：已接受 · 2026-11-23

## 背景

用户 2026-11-23 统一了项目文件名索引之后，要求把同类散在各处的实现也统一（盘点见 `designs/可统一能力盘点-分析.md` 第 1 项）。版本管理是重复最多、真实出事最多的一块：

- 判断目录归哪种版本管理有两份：面板 `server/projects-analyze.ts` 和 UE 插件 `ue/server/detect.ts`，P4 配置文件名一个认 8 个、一个认 4 个，往上找 6 层和 12 层，同一层 svn / p4 先后不同，同一个目录两边可能判断成不同的版本管理。
- 跑 p4 有四套：`p4Runner`（runProcess）、`vcsRun`（execFile）、UE 插件自己的 execFile（不设 PWD，Mac / Linux 上 p4 按 PWD 找 `.p4config` 会连错 client；git 也绕过了 `server/exec/git.ts`）、表格插件。没有统一限流和计数，查不出「谁在反复跑 p4」。
- P4 改文件前后的签出规则有三份：内置钩子 `p4-auto-open`、UE 保存资源、表格保存。2026-11-23「改动不进默认 Changelist」在面板和 UE 各修了一遍，表格那份还只签只读文件。

## 决策

1. 新模块 `server/vcs/`，开放给插件（`shared/plugins/host-modules.json`）：
   - `detect.ts`：`detectVcs(dir)`，唯一的判断。P4 配置文件名取两份的并集加环境变量和 `p4 set` 里的 P4CONFIG（进程里只问一次），往上找 12 层，同一层 git → p4 → svn。不跑 `p4 where`。
   - `run.ts`：`vcsExec('p4' | 'svn', args, cwd)`，唯一起 p4 / svn 进程的地方：设 PWD 和 childEnv、超时、输出上限、每种命令并发最多 8 个。`p4Runner`、`vcsRun` 改成它上面的两种写法，签名不变。git 照旧只走 `server/exec/git.ts`。
   - `p4-plan.ts`：`p4WritePlan(run, files)` 问一次 `fstat` 算出要 edit / add / 已打开 / 落后的二进制资源；`p4Open(run, 'edit' | 'add', files)` 执行并过滤「已打开、被 .p4ignore 忽略、不归这个 client」这类不算错的报错。规则照用户 2026-11-23 定的：在库里没打开的不论只不只读都签出，已在 pending 里的不动，库里没有 / 已删除 / 本地没有的写完后 add，不 sync，只有落后的二进制资源交给调用方去问。
   - `p4-path.ts`（2026-12-23）：文件路径和 p4 参数的换算只有这一份，拿路径拼 p4 参数的地方都走它。以前各处直接拼，名字里带 `@` 的文件签不出、加不进，也没有提示。
   - `tracked-files.ts`（2026-12-23）：`moveTracked` / `removeTracked`，磁盘上改名、删除，同时记成 `p4 move` / `p4 delete`。UE 插件先写了一份，表格、自建工具也要用，收回面板并开放。
2. 调用方：钩子 `server/hooks/p4-open.ts` 用 `p4WritePlan` / `p4Open`；UE 插件保存资源（`ue/server/p4-checkout.ts`）、表格插件保存和换版本（`tables/server/tables/routes.ts` 的 `p4Edit`、`write.ts` 的 `ensureWritable`）改用同一份；UE 插件里所有 p4 / svn / git 调用经 `ue/server/vcs.ts` 走面板的入口。
3. `server/projects-analyze.ts` 保留 `detectVcs` 的导出，给还没升级的旧版插件用（它一直是开放模块）。

候选方案：

- **只修 UE 那份、不建模块**：没选。规则还会再分叉，下次又要修三遍。
- **签出规则做成插件接口（ctx.vcs）**：暂不做。开放模块已经能让插件直接用同一份代码，接口版本不用为此再升一次；以后需要按项目设置调规则时再收进 SDK。

## 补充（2026-12-23）

- **标着删除又有新内容**：原来当成「已打开」不动，用户删掉一个文件又在老位置存一个同名的（或 A 改名成 B 再建 A），提交时库里的文件被删，新内容只留在本机，也没有提示。改成取消删除、重新签出，留在原来的变更列表；改名走的把新名字那头降成单纯新增（历史不连着，内容不丢）。候选「提醒用户自己处理」没选：文件已经写好了，用户想要的就是新内容，提醒只会在提交时才被看到。
- **服务器没响应时短期熔断**：顺带跑的 p4（存盘、自动签出）等到超时一次后 45 秒内不再等，按连不上走现有的降级和提示，到点自动再试（只放一个、最多 8 秒）。用户自己点的不看熔断。候选「把超时改短」没选：正常但慢的服务器（跨国、大批文件）会被误伤。
- **没记进 P4 要说**：`p4Open`、`writeTracked` 返回原因，调用方带给用户或 Agent。
- **面板跑的 p4 不用外部比较工具**：`p4 diff -du / -ds` 也会去打开用户设的 P4DIFF，差异和行数取不到，开窗口的还会卡到超时。`vcsExec` 起 p4 时把 P4DIFF、P4DIFFUNICODE、DIFF 清空，只影响面板自己跑的；Agent 在命令行里跑的不改。
- **用真的 p4d 测**：P4 的单测以前全是手写的假应答，写错了测试照样是绿的，用真的一核对查出六处毛病。现在临时起一个真 p4d 跑单测和端到端（程序不进仓库，用的时候从 Perforce 官方站点下），假应答换成录下来的。CI 单独一个流程（`real-p4.yml`）：候选「放进平时的检查、每次都下载」没选，下载站点不通时会把无关的提交判红；候选「把程序放进仓库」没选，45 MB，也不归我们分发。用法见 [vcs 模块说明](../modules/vcs/README.md)。

## 影响

- 新代码判断版本管理、跑 p4 / svn、改 P4 里的文件，只用 `server/vcs/`（AGENTS.md「先找能共用的」一条）。
- UE、表格插件依赖新的开放模块，旧面板装不上新插件（安装时按 `hostModules` 核对，会提示升级面板）。
