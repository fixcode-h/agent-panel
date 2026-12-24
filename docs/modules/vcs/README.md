# vcs：版本管理服务

- 状态：documented
- 职责：判断目录归哪种版本管理、跑 p4 / svn（设 PWD、限流、计数、服务器没响应时短期不再等）、P4 改文件前后的签出规则、改名和删除记进 P4；面板和插件共用
- 源码：`server/vcs/`
- 入口：`server/vcs/detect.ts`、`server/vcs/run.ts`、`server/vcs/p4-plan.ts`、`server/vcs/p4-path.ts`、`server/vcs/tracked-files.ts`、`server/vcs/pending.ts`
- 关键词：版本管理、detectVcs、p4 edit、p4 add、签出、changelist、P4CONFIG、vcsExec、p4WritePlan、p4Esc、文件名带 @、moveTracked、removeTracked、p4 move、p4 delete、服务器没响应、pendingChanges、待提交、已暂存、真 P4 测试、p4d、startP4Sample、p4Reply
- 更新：2026-12-23

为什么这么定见 [ADR 0073](../../adr/0073-vcs-service.md)。

## 入口

| 文件                          | 做什么                                                                                                                                                                                                                                                       |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `server/vcs/detect.ts`        | `detectVcs(dir)`：往上找 `.git` / P4 配置文件 / `.svn`，同一层 git → p4 → svn，最多 12 层，不跑 `p4 where`                                                                                                                                                   |
| `server/vcs/run.ts`           | `vcsExec(cmd, args, cwd)`：唯一起 p4 / svn 的地方；`vcsWhy` 拼失败原因、`vcsDown` 认「服务器连不上」                                                                                                                                                         |
| `server/vcs/stall.ts`         | 服务器没响应时的短期熔断，只有 run.ts 用：带 `auto: <工作区根>` 的调用（存盘、Agent 改文件前后的自动签出）等到超时一次后，45 秒内直接按连不上返回，到点放一个去试、最多等 8 秒                                                                               |
| `server/vcs/p4-path.ts`       | 文件路径和 p4 参数的换算：`p4Esc` 转义、`p4Unesc` 还原、`p4Tree` 整个文件夹、`p4Pattern` 可能已经是 p4 写法的                                                                                                                                                |
| `server/vcs/p4-plan.ts`       | `p4WritePlan` 算出 edit / add / 已打开 / 标着删除的 / 落后资源；`p4Open` 执行 edit / add，返回没办成的原因                                                                                                                                                   |
| `server/vcs/tracked-files.ts` | `moveTracked(from, to)`、`removeTracked(abs)`：磁盘上改名、删除，同时记成 `p4 move` / `p4 delete`（不提交）；返回没记进 P4 的原因。`recordOnDisk`：磁盘上已经删掉、改好名的只补 P4 记录                                                                      |
| `server/vcs/pending.ts`       | `pendingChanges(dir)`：dir 下没提交的改动，P4 按变更列表、Git 按已暂存 / 未暂存 / 未跟踪分组（契约 `shared/vcs/pending.ts`）；按版本管理种类登记提供者（`registerPendingProvider`），接 SVN 等只加一个文件（P4 在 `pending-p4.ts`、Git 在 `pending-git.ts`） |
| `server/vcs/p4-print.ts`      | `p4Print(文件#版本, cwd)`：库里某一版的内容；没有这个文件、这一版，或那一版是删除时是 null，不是空文件                                                                                                                                                       |
| `server/vcs/p4-resolve.ts`    | 同步过别人的新版本、还没 resolve 的文件怎么认（`fstat` 的 `unresolved`）、给 Agent 的下一步                                                                                                                                                                  |
| `server/vcs/p4-why.ts`        | `p4Why(stderr)`：这条命令是不是真的失败了、一句话原因；「没有打开的文件」「不在库里」是答案，不算失败                                                                                                                                                        |

`server/p4-split.ts` 的 `p4Runner`、`server/exec/vcs-run.ts` 的 `vcsRun` 是 `vcsExec` 上的两种写法（返回行文本 / 失败就抛），签名为了插件兼容保留。git 只走 `server/exec/git.ts`。

## 谁在用

- 内置钩子 `p4-auto-open`（`server/hooks/p4-open.ts`）：Agent 改文件前后签出，命令盖掉（cp、mv）、就地改（`sed -i`）的已有文件也签，它自己 `p4 edit` 的不抢着签；补丁、命令（rm、mv……）删掉、改名的工具后登记成 `p4 delete` / `p4 move`（`p4-gone.ts`，认命令的在 `shell-moves.ts`），脚本里删的看不出来。同一轮里签出过的不再问；换了一轮、隔了 5 分钟、文件变回只读（撤销、用户在 P4V 里提交或还原过）就重新问。
- 每轮改动的撤销（`server/turn/keep/p4-undo.ts`）：写回文件前后把签出、变更列表、删除和改名一起还原，还没 resolve 的签出留着、告诉用户，见 [ADR 0112](../../adr/0112-kept-turn-changes.md)。
- 每轮改动里命令行改的文件（`server/turn/keep/commands.ts`）：一轮最多问两次打开着哪些、一次 `reconcile -n`。
- 按类型分 changelist（`server/p4-split.ts`，面板工具 `p4_split_changelists`）：几个对话、用户自己都在同一个 default 里，没写 `files` 时只分这个对话改过的（`server/tasks/p4-owner.ts`：编辑工具改的、命令改的、子对话名下的认领；以前改过、后来是别的对话在改的不算），剩下的列出来写明哪个对话改过或不清楚。写了 `files` 的照写的分；从编号的分，挪空了才删原来的。改名的一对 P4 只能放在一起（`reopen` 挪一头另一头跟着走），按新名字分类。P4 连不上、超时时（分到一半才断的也算）说「问不到、一个都没分」，不说成没有打开的文件、不是这个对话改的；编号不存在、没登录这类照 P4 的原话说，不叫它等恢复。
- UE 插件：`ue/server/vcs.ts`（所有 p4 / svn / git 调用）、`ue/server/p4-checkout.ts`（保存资源前后签出）、`ue/server/detect.ts`。
- UE 插件：资源页左栏「版本管理」（`ue/server/vcs-pending.ts` 经 `pendingChanges` 取数）。
- 表格插件：`tables/server/tables/routes.ts` 的 `p4Edit`、`write.ts` 的 `ensureWritable`、`vcs-ops.ts`。

## 接新的调用方

- 判断版本管理用 `detectVcs`，不要自己往上找配置文件。
- 要改 P4 里的文件：`p4WritePlan` → 有 `stale` 先问用户（Agent 发起的改动）→ `p4Open(run, 'edit', plan.edit)` → 写 → `p4Open(run, 'add', plan.add)`。写项目目录里的文件直接用 `writeTracked` / `trackWrite`（[project-data](../project-data/README.md)），不自己拼这几步。
- 改名、删除用 `moveTracked` / `removeTracked`，不要先 `rename` 再想办法补：旧名字会留在库里。上级目录是软链接的按真实位置记进 P4；要改名、删除的自己就是软链接时只动链接，不碰它指的文件。
- `p4Open`、`writeTracked`、`moveTracked`、`removeTracked` 返回的原因要带给用户或 Agent：文件已经写好了，不说的话提交时才发现漏了。
- 顺带跑、用户没在等结果的 p4 给 `p4Runner(cwd, { auto: 工作区根 })`；用户自己点的（刷新、提交、历史）不给，照常等满，跑通了会顺便解除熔断。
- 插件里 import `@panel/server/vcs/...`（开放模块）；不照面板布局放文件的插件（UE）在 `panel-modules.d.ts` 里声明类型，并且在函数里动态 import，免得纯逻辑单测要拉起面板。

## P4 的几个坑（用 2025.1 的 p4d 试过）

- **文件名带 `@ # % *`**：命令参数里要写成 `%40 %23 %25 %2A`（`p4Esc`）；只有 `p4 add` 认原样的文件名、还要加 `-f`，传转义过的会加成另一个文件。`p4Open` 收原样的本地路径，两种都替你处理。输出里 `clientFile`、`path`、`%path%` 是原样的，库路径（`depotFile`、`movedFile`）是转义过的，拿来和本地文件比要先 `p4Unesc`。
- **没办成也可能退出码 0**：`can't edit / add …`、改名盖到库里已有文件上时的 `is synced; use -f to force move` 写在 stdout 上，`file(s) not on client` 写在 stderr 上，退出码都是 0；反过来 `add -d` 拆开改名时本地没有新名字那份会退出码 1，其实已经拆开了。认「没办成」的写法集中在 `P4_REFUSED`，判断签出用 `p4Refusals`，不看 `ok`。
- **标着删除又有新内容**（先删掉又在老位置建同名、A 改名成 B 再建一个 A）：不管的话提交时库里的文件照样被删，新内容只留在本机。`p4WritePlan` 把它列进 `edit`（同时列在 `dropped`），`p4Open` 取消删除再签出，留在原来的变更列表；改名走的，新名字那头变成单纯的新增，内容都在，历史不连着。本地没有这个文件时不替用户撤删除；库里这期间也被别人删掉了的按新文件 `add`（签出的话提交会被拒）。
- **`-k` 只改服务器上的记录**：改名、删除都先动磁盘再用 `-k` 记，P4 连不上时磁盘操作照样成功。新位置在库里已经有文件的，`p4 move` 不肯，记成「删旧的 + 改新的」。`p4 move` 不看 `.p4ignore`（`p4 add` 会拒绝），登记之前先用 `p4 ignores -i <本地路径，不转义>` 问一次新位置是不是忽略的。
- **只改大小写的改名**：不分大小写的服务器（Windows 上的常见）把两个名字当成同一个文件，记不了；`moveTracked` 返回原因，不标删除。
- **`p4 print -q` 问不到时退出码也是 0、什么都不输出**：没有这个文件、没有这一版、那一版是删除，和「文件是空的」分不开。取内容用 `p4Print`（不带 `-q`，看有没有头一行）。
- **`-F` 要和 `-ztag` 一起**：`have`、`opened` 这类命令单写 `-F '%path%'` 时一行都不输出、退出码 0。
- **`p4 diff -du / -ds` 会打开用户的外部比较工具**：设了 P4DIFF（环境变量或 `p4 set`）、P4DIFFUNICODE、DIFF 的机器上都会。`vcsExec` 跑 p4 时把这几个清空，只影响面板自己跑的。
- **连不上服务器时 stderr 第一行只有 `Perforce client error:`**：原因在后面几行，写给人看用 `p4Why`，不取第一行。
- **签出着的文件同步过之后就不算「落后」了**：同事先提交、用户 `p4 sync` 到新版本时，本地内容不动，`haveRev` 已经等于 `headRev`，要靠 `fstat` 的 `unresolved` 才知道提交前还得 resolve（还没 resolve 时那条记录里有这个键、值是空的，resolve 完换成 `resolved`；`p4 opened` 里没有）。认法和给 Agent 的下一步都在 `server/vcs/p4-resolve.ts`：`vcs_status`、`p4_split_changelists`、待提交列表（`PendingFile.unresolved`）、撤销都标出来，面板和 Agent 都不替用户 resolve。
- **「别人也打开着」在 `-ztag fstat` 里是第二层**（`... ... otherOpen0 mate@mate`、`... ... otherOpen 1`）：`parseZtag` 只认一层，读不到。所以改资源前的拦截、`vcs_status`、待提交列表里「别人也开着」一直没有生效；`server/vcs/real-p4.test.ts` 里有一条标着 todo 的用例，修不修等用户定。

## 用真的 P4 测

单测和端到端可以在本机临时起一个真的 p4d 来跑，不用连任何服务器：

```bash
npm run test:p4 -- --install   # 第一次：从 Perforce 官方站点下 p4 和 p4d 到 .tmp/p4（核对 SHA256），再跑单测和端到端
npm run test:p4                # 之后
npx tsx --test server/vcs/real-p4.test.ts server/turn/keep/keep-p4.test.ts   # 只跑单测
node scripts/e2e.mjs 21-p4 22-p4-turns 23-p4-review 25-outside-guards   # 只跑端到端分片
npm run test:p4 -- --record    # 重录 server/vcs/fixtures/p4-replies.json
```

- **没有 p4d 就是没测**：单测汇总、端到端汇总都写「跳过，这次没有测」和原因，`npm run test:p4` 直接失败。p4d 按 `AGENT_PANEL_E2E_P4_BIN`（目录）、`.tmp/p4`、PATH 的顺序找，支持 2024.1–2025.x（2026 起的要先设密码，没做），在 Linux / macOS / WSL 里跑。
- **CI**：平时的「检查」里没有 p4d。`.github/workflows/real-p4.yml` 在改到 P4 相关代码时跑一次、每天定时跑一次主干：测试没过标红；推送触发的那次下载不成不标红，只在运行页写明没测。
- **别用 root 跑**：P4 里没签出的文件是只读的，root 照样写得进去，「写不动」的问题测不出来（CI 上是普通用户）。云端容器常常就是 root，换个普通用户跑：`useradd -m ptest`，另开一个工作目录 `chown -R ptest` 给它（测试要往 `logs/` 写），在里面 `env -i PATH=$PATH runuser -u ptest -- npm run test:p4`。
- **不碰本机的 P4**：只听 127.0.0.1，数据在系统临时目录，用完停掉删掉；本机的 `P4PORT` 这些设置不带进去。

写用例用 `server/vcs/fixtures/real-p4.ts`：

```ts
import { noP4, startP4Sample } from './fixtures/real-p4.ts'

test('……', { skip: noP4 }, async () => {
  const { p4, me, mate, project } = await startP4Sample()
  try {
    // me 是我的工作区、mate 是同事的，都同步到同一版；project 是 me 里的 Game/ 目录，当项目目录用
    mate.submit({ 'Game/Source/Hero.cpp': 'int Hp = 1;\n' }, '同事先提交') // 我这边就落后了
    me.must(['edit', me.at('Game/Script/main.lua')]) // 直接跑 p4，出错就抛；me.p4() 不抛
    me.opened() // { 'Game/Script/main.lua': 'edit' }，在某个 changelist 里的写成 'edit@12'
  } finally {
    await p4.stop()
  }
})
```

- 样例（`P4_SAMPLE`）有 C++、Lua、假的 `.uasset`（二进制）、名字带中文和 `@ # %` 的、名字带「 - 」的、CRLF 的、一个不设只读的。要空库自己搭用 `startP4()` + `p4.workspace(名字)`；`{ nocase: true }` 是不分大小写的服务器（Windows 上的 p4d 都是）。
- 被测的代码跑 p4 时要用 `p4.env` 里的 PATH 和 P4 变量：单测参照 `real-p4.test.ts` 开头的 `before`（先去掉本机自己的 P4 设置），要写数据目录的先设 `AGENT_PANEL_DATA` 再 `await import` 这个工具（它会带进服务端模块，静态 import 的话测试数据会写进本机真的数据目录，2026-12-23 踩过）；端到端用 `scripts/e2e/p4-project.mjs` 的 `runP4Shard`（起 p4d、建项目、让假 CLI 照清单改文件），参照 `21-p4.mjs`（签出、断线、收尾）、`22-p4-turns.mjs`（每轮改动、撤销）和 `23-p4-review.mjs`（评审只看增量）。`p4.calls()` 是它跑过的命令，看有没有多跑、跑没跑不该跑的（sync、submit）。
- 服务器的毛病：`p4.down()` / `up()`（马上报连不上）、`hang()` / `resume()`（收了连接不回话，要等到超时；端到端里用 `AGENT_PANEL_VCS_TIMEOUT_MS` 缩短）、`slow(毫秒)`（每条命令都慢）。
- 端到端里让假 CLI 照真的 Claude Code / Codex 改文件（先问钩子，只读的写不动）：任务里写 `EDITS(<清单文件>)`，写法见 `scripts/fake-cli/edits.mjs` 开头。

不起服务器的单测要假应答时，用录下来的：`p4Reply('fstat.behind', { me: 目录 })`（`server/vcs/fixtures/p4-replies.ts`，名字看 `p4-replies.json`），不手写——以前手写的写错了几处，单测一直是绿的。没有的就在 `record-p4.ts` 里加一条再 `--record`。假 p4（`fixtures/fake-p4.mjs`）要能记住状态时用；`fake-p4.test.ts` 拿它和真 p4 跑同一串命令逐字对照，加了新写法把命令也加进那一串。
