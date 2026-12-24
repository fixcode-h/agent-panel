# server · 数据落盘、对话日志与附件

[server 模块](README.md)的子页面：原子写入与损坏恢复、数据版本号与一次性迁移、对话文件的追加写、对话专属日志、附件落盘。模块的状态块、`server/tasks/index.ts` 拆分表、入口、依赖和回归验证见 [README.md](README.md)，Bug 记录见 [bugs.md](bugs.md)。

2026-10-31 从 `README.md` 原样挪出（文字没改），各条的日期和结论以当时为准。

## 数据落盘与损坏恢复

用户数据都是数据目录下的 JSON 文件，写入集中在 `server/store.ts` 的 `writeJsonAtomic`，任务记录和对话文件在 `server/tasks/store.ts`。断电、强制重启后「文件长度对得上、内容全是 `0x00`」是这里必须防住的失败模式（起因见 [bugs/restart-lost-conversations.md](bugs/restart-lost-conversations.md)）。

**写入路径**：`open(tmp)` → `writeFile` → **`fh.sync()`** → `close` → `rename(tmp, file)` → `fsyncDir(父目录)`。

- **每次写都 fsync 临时文件**，不能省：`rename` 是原子的，但它只保证「名字换代」，不保证数据已经在盘上。省掉 fsync 就会在断电后读到空洞文件。
- **fsync 失败就不 rename，直接抛错**：留着旧文件比换成一个可能全 0 的新文件安全。
- **rename 之后刷父目录**（`fsyncDir`）：Windows 上打不开目录句柄，`process.platform === 'win32'` 时直接跳过；其他平台打开或 fsync 失败也静默跳过（部分网络盘、容器挂载不支持）。目录项丢了最坏是回到上一个版本的文件，不会出现内容全 0 的文件。
- **性能**：消息文件前面有 `MSG_GAP`（400ms）合并窗口，流式输出时每秒最多几次写盘，fsync 的代价被摊掉；`compact` 参数只影响是否缩进，走同一条落盘路径。

**读取路径**：三种状态分开。

| 函数                                    | 返回                                                                                                              |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `readJsonDetailed(file)`                | `{ state: 'missing' }` / `{ state: 'ok', value }` / `{ state: 'broken', broken: { file, backup, reason, size } }` |
| `readJson(file)`                        | 旧签名，返回 `readJsonDetailed().value`（坏文件和不存在都得到 `undefined`），老调用方不用改                       |
| `archiveBrokenFile(file, reason, size)` | 把文件挪进 `broken/<原文件名>.broken-<时间戳>` 留档，返回同一份 `BrokenJson`（`archived` 说明真的挪走没有）       |
| `lastBroken(file)`                      | 这个文件最近一次坏掉的留档，按原路径认；没坏过、备份被删了是 `undefined`。重启后靠它分清「坏过」和「从来没有」    |

小工具（frp、程序走代理、百度网盘）各自的配置文件都经 `server/tools/config-file.ts` 的 `toolConfig(...)`：读、zod 校验、解析不了或校验不过就走上面的留档、读改写排队、0600 原子写；坏过又没重新存过时（中间重启过面板也算）`notice()` 给一句带备份路径的话，放进各工具概览的 `configNotice`，页面由 `ToolFrame` 的 `notice` 显示。新的小工具配置也用它，不自己 `readFile` + `JSON.parse`。

留档约定：坏文件**只挪不改**，原始字节原样保留；旁边另写一份 `<backup>.broken.json` 说明（`file` 原路径、`backup` 备份路径、`reason` 原因、`size` 字节数、`at` 时间、`stamp`）。备份名已被占用时自动往后加序号（`-2`、`-3`…），同一毫秒里归档两次同名文件不会覆盖前一份。`archived: false` 表示文件被别的进程占着没挪动，它还在原位，下次启动会再处理一遍——日志会写明，不让调用方以为已经留档。除了 JSON 解析失败，「能读成 JSON 但内容用不了」的文件（任务记录、对话文件）也走 `archiveBrokenFile`，免得每次启动重读同一个用不了的文件。例外：`server/settings.ts` 的「JSON 能解析但字段不合法」分支仍是自己 `rename` 到 `broken/`、不写 `.broken.json` 说明（那里只求不让每个接口都 500）。`broken/` 在数据目录里、不在缓存目录里，设置里清理缓存不会删它。

**任务记录丢失时的自动恢复**：`server/tasks/store.ts` 的 `load()` 在同一次扫描里同时收集 `<id>.json`（任务记录）和对话文件（`<id>.messages.jsonl`），对「有对话、但记录缺失或坏掉」的 id 调 `rebuildMeta()`（`server/tasks/rebuild-meta.ts`）。

- **什么时候重建**：对话文件至少读得出一条消息，反推出的记录也过 `Task.safeParse`。重建出的记录形态固定：`mode: 'chat'`、`status: 'stopped'`、`stopReason: 'restart'`、`simulated: false`、标题取用户第一句（没有用户消息时 `t('恢复的对话')`）、`createdAt` / `updatedAt` 取首尾消息的 `at`、`messages` 只放用户消息、`turnSeenAt` 取最后一条消息（不亮成未读）。写回磁盘后放进内存的 map，下次启动不用再重建。
- **什么时候只留档不重建**：对话文件本身坏了 / 全 0 / 能读成 JSON 但不是消息 / 是空的，或者反推出的记录过不了 schema。这时不写任何任务记录（不伪造、不写半截），把用不了的文件归档并打出带 id 和字节数的日志。归档后下次启动看不到它，因此不会反复重试。空对话不重建一个 0 条消息的空任务（断电后可能出现「记录全 0 + 对话文件是空的」）。
- **对话文件读不出来时不拖垮列表**：`rebuildMeta()` 的读取包在 try/catch 里，`EBUSY` / `EPERM` / `EACCES` 这类读错误只跳过这一个任务并打日志，下次启动再试；`all()` 里一次读失败会清掉 `loading`，下一次请求重新读，不让瞬时错误变成永久故障。
- **原记录没能留档时不覆盖**：`archiveBrokenFile` 返回 `archived: false`（文件被占用）时，重建只让任务本次可见、不写盘，原文件一个字节不动，下次启动再处理。日志也据此区分「已留档」和「没能挪进缓存目录」。
- **记录过不了 schema 时先留档再重建**：不直接覆盖原文件，原来那份（可能手修一下还能用）保留在 `broken/` 里。
- **只剩旧格式 `<id>.messages.json` 的重建不了**：这一版读不了它，日志里写明文件在哪，文件原地不动。
- **已有任务记录的 id 不会被重建覆盖**（用户自己改过的标题不能被盖掉）。重建写盘失败只打日志，本次启动仍然让它可见，下次启动再试。

**给以后改这块的人**：新增数据文件时用 `writeJsonAtomic`，别直接 `writeFile`；判断「数据不存在」之前先想清楚「文件坏了」和「文件没有」是不是一回事，需要区分就用 `readJsonDetailed`，不要拿 `readJson` 的 `undefined` 同时表示两种含义。

## 同一个对话在内存里只有一份

面板里几十处代码都是「取出对话、等 git / 联网 / 停进程、改几个字段、整份写回」。以前执行器拿一份拷贝，存储缓存里另有一份，被挤出缓存再读盘又是一份：拿着旧那份的一处写回，就把中间别处写的（改名、置顶、子对话的回报、刚开的独立分支）盖掉。现在同一个对话始终是同一个对象：

- **`server/tasks/held.ts`**：最近用过的 12 份（合计 1600 万字符）一直留着；被挤出去的留弱引用，还有人拿着就接着给同一份，没人拿着才放掉、下次读盘。
- **`store.edit`（`server/tasks/store-write.ts`，新代码都用它）**：只提交要改的字段。
  - `edit(id, (task) => ({ 字段 }))`：回调拿到的一定是现在的那份，当场跑完就合并、落盘，从取到写中间插不进别的事；要等的先等完，把结果带进回调（写成 async 类型不过）。消息、收件箱在回调里接着现在的加、改；返回 null 就是看过之后不用改，什么都不写。整份 `{ ...task, 字段 }` 类型也不过，只能写改了的那几个。
  - `edit(id, { 字段 })`：不看现在的值、也不改消息的（已读、置顶、归档、回收站），不读也不写对话文件，几 MB 的对话改个小字段不用等。原来的 `updateMeta` 并进了这里。
- **`store.update`**：整份写回，留给执行器落盘和还没迁的旧代码。把传进来的合进内存那一份、返回的也是它，不换对象。带完整对话的少了的键就是清掉了；不带 `messages` 的只盖传进来的几个字段；列表里拿到的摘要（只有用户消息）写回时不会把完整对话截短。各文件里用了几处由结构检查的 `taskWrites` 记着，只许变少。
- **执行位（`server/tasks/slot.ts`）**：`reserve` 用 `store.own` 拿内存里那一份，不再拷贝，开始一轮也不用整份复制几 MB 的对话。占住以后没开起来，用 `keepRunState` / `keepTurn` 把改过的几个字段还原。
- **放弃卡住的执行（`store.detach`）**：唯一换对象的地方。那一轮的引擎可能过一会儿才回过神来接着改，所以内存里换成拷贝，原来那个作废，再写回会被忽略并记一行日志。放弃之前就取出了对话、正等着别的事的地方，用 `freshTask`（`server/tasks/read.ts`）顺着 `held.ts` 的 `currentOf` 换到现在的那份；`store.own` 占执行位时也换。对话已经永久删除的不放回内存。
- **前后比较**：上一次写回的对象到下一次已经变了，`onTaskChange` 给的「之前」是 `TaskMark`（`server/tasks/task-mark.ts`）：完成时间、状态、待确认数、收尾请求、做完的步骤这几样普通值。

写接口时照 [task-record 教训](../../lessons/task-record.md) 用 `store.edit`。2026-12-23 把剩下的一百多处 `store.update` 逐个看过：中间等过、手里又不是现在那份的换成了 `edit`（发 `/bug` 标记、子对话合回后的标记、合回后等父对话测试）；等的时候那一轮正好被放弃会写到作废那份上的，改成等完再换到现在的那份（后台命令结果收口计划、诊断报告的决定、停止时撤掉等用户做的事）。其余手里就是内存里那一份、或者取和写之间没有等，改到那块代码时顺手换。还留着的一处：子对话请求收尾（`merge/submit.ts`）中间要提交分支、读改动，那一轮这时被放弃，请求照样叫醒父对话，但子对话上没有「待收尾」的记录。

- 回归：`server/tasks/store-same.test.ts`（同一份、挤出去找回、摘要写回、清字段、`edit` 的并发）、`slot.test.ts`、`after-wait.test.ts`（各接口等的时候又被改）、`stale-hold.test.ts`（手里那份已经作废或过时）、`scripts/e2e/16-shared-dir.mjs`。

## 数据版本号与一次性迁移（ADR 0060）

- 数据目录的 `data-version.json` 记着数据是第几版；`server/index.ts` 在 `ensureDataDir()` 之后调 `runMigrations()`（`server/migrations/index.ts`），依次跑版本号更大的迁移，每跑完一个写回。数据导入（`server/data.ts` 的 `/import`）换上备份后从最低升级起点（`MIN_DATA_VERSION`）重跑一遍，迁移没成就整个换回原来的数据。新装（没有版本文件、也没有设置 / 项目 / 对话）直接记成最新版本。
- 新迁移：建 `server/migrations/<四位版本号>-<名字>.ts`，导出 `{ version, name, older, run(ctx) }` 并登记进 `MIGRATIONS`。必须幂等；`older` 写一句「不认识这一版的旧程序会看不到什么」，退回确认框和页面提示直接用它；要改的文件不在 `SNAPSHOT_PATHS`（`server/backup/snapshot.ts`）里就加进去，否则退回时换不回去。改文件前照样 `ctx.backup(file)` / `ctx.moveToBackup(file)`，整份备份管不到的才真的落在 `backup/<NNNN>-<名字>/`，只留最近 3 个版本的目录。一个迁移失败：版本号停在它前面，面板照常启动，下次再试。
- 升级前的整份备份 `backup/data-v<版本>-<时间>/`：`snapshot.json`（数据版本、时间、面板版本、`done`）、当时的 `data-version.json`、`files/<相对路径>.gz`。先写 `.part` 再改名，只有完整的才算数。留最近 5 份、合计最多 2 GB。
- 退回旧版本：`server/update/data-choice.ts` 认出那个包读得到第几版数据，`server/backup/restore.ts` 的 `dataGap` 算出会缺什么、有没有能用的备份，用户选「只换程序」或「连数据一起」。换程序文件在 `server/update/program-files.ts`，顺序和失败时怎么换回在 `replace.ts`。数据比程序新时 `GET /api/data/version` 带 `newer`，页面顶部由 `web/src/components/layout/DataVersionBanner.tsx` 提示。
- 最低升级起点 v0.29.150（数据版本 13，用户 2026-12-10 定）：0001–0013 已删，`runMigrations` 对更老的数据（含没有版本文件但有数据的）返回 `tooOld`，启动时提示先装 v0.29.150（`UPGRADE_FROM`）启动一次。现有迁移从 `0014-flow-ask` 起；遍历任务目录的 `taskDirsIn` 在 `lift-tasks.ts`。
- 回归：`server/migrations/migrations.test.ts`、`server/update/data-choice.test.ts`（跨过一次数据升级再退回，走真的迁移、备份和换程序）。

## 供应商的密钥（数据版本 29 起）

- `apis[].apiKey` 加密存在 `secrets/store.json` 的 `api` 命名空间，名字是供应商 id；`settings.json` 里一律是空串。只在 `server/settings.ts` 读写设置文件的地方转换（`server/secrets/api-keys.ts`）：读时填进内存，写时抹掉，别处照旧从 `getSettings()` 取。写设置文件只有一个函数（`writeFile`），补默认值后写回也走它。
- 先存进去、从盘上重新读一遍解得开，才抹文件里的明文；存不进去时明文留在文件里（那是唯一的一份），用户刚填的则报错、不落盘。文件里有明文就以它为准并马上搬走：退回旧版本又填过的、手工填的、测试脚本写的。
- 加密存放里的只在用户清掉密钥、删掉供应商时删，而且拿上一份内存里的设置比，在设置文件写好以后才删。解不开的内存里也是空的，设置文件坏了按默认跑时供应商是空的，导入备份会换掉整份供应商，这些都不算用户删的。
- `secrets/key` 只在它不存在、而且一项都没存过时才生成。读不了、长度不对、存着东西 key 却没了，`store.json` 不是合法的 JSON，都抛 `SecretFileError`（写清哪个文件、怎么办），两个文件都不动：以前一时读不出来就重新生成一把，存着的全部解不开。
- 解不开的那几家：`lostApiKeys()`；启动前由 `apiNotReady()`（`server/exec/api-ready.ts`，里面问 `lostKeyText()`）拦下。是文件读不出来的，读设置时隔几秒再试，放回来就好，不用重启。
- `secrets/` 不进导出、不进升级前的整份备份：导入、还原碰不到它，换了电脑要重新填。**升级到 29 之前留的整份备份里，`settings.json` 带着密钥原文**，只留最近几份，会自然清掉。加密挡的是顺手读到和跟着备份出去，挡不住专门来解密的本机程序；Agent 读 `secrets/` 由 `server/hooks/guards-panel.ts` 拦。
- 花费账本 `usage/` 也不进导出、导入、清空：跟着换掉、清掉的话，这个月花了多少就归零，全局上限跟着失效。
- 回归：`server/secrets/api-keys.test.ts`、`server/secrets/store.test.ts`、`server/migrations/0029-api-keys.test.ts`。

## 导入导出备份

- **导入**（`server/backup/import.ts`）不先删：一次导入一个目录 `backup/import-<时间>/`，备份先整份写进里面的 `.new/` 并逐个核对，再逐类改名——现有的挪进这个目录（相对路径不变），`.new/` 里的换上去，最后跑迁移。只换备份里带的几类；旧数据就留在这个目录里，只留最近 3 份，设置 →「数据」→「迁移」列出位置，可以「换回这份」（`restoreKept`：复制过去、不直接挪，换到一半出错时留着的那份还在）。还原升级前的备份、把换下来的数据换回来也走这一套（`swapData`），`import.json` 的 `why` 记是哪一种；同一时间只换一份（`lockData`）。还留着换下来的数据时，启动时的附件清理（`cleanupUploads`）不删那之前传的附件（`lastSwap`），那份里的对话可能还在用。
- 换数据不重启面板：内存里留着数据目录里某个文件的副本的模块，都要用 `store.ts` 的 `onReset` 登记怎么丢掉，否则换上之后照旧按老的那份走、下一次保存还会把它写回去（`server/backup/caches.test.ts`）。
- **记着本机动过什么的账本不跟着换**（`server/backup/machine-files.ts` 的 `MACHINE_FILES`）：技能装到了哪些 Agent、挂载、面板外写过哪些文件这些，记的是 Agent 目录里现在的样子，导入、还原、退回版本都沿用本机现在的。换成别处的，已经装出去的东西就认不出是面板放的，更新、卸载不了。新加这类账本要登记进去。本机还没有这份账本时（同一台电脑换了空的数据目录再导入自己的备份），装过的技能、挂载这两份按内容核对，和现在的样子对得上的几条接用备份里的（同一个文件的 `STILL_HERE`），改过的、写着别处的不接，其余几份没法核对，照旧不带。旧版本放在面板外的东西清到哪一步了（同一个文件的 `CLEANUP_MARKS`）只在程序不换时沿用：退回旧版本用备份里那时的，旧程序会把那些再放回去，更新回来要重新清一次。
- 做到哪一步记在目录里的 `import.json`（`staging` → `swapping` → `done`）。任何一步失败都倒着改名换回来，`data-version.json` 也一起换回；改名被占用时先重试（`server/disk/busy-retry.ts`）。面板在换到一半时退出，由 `server/index.ts` 在跑迁移之前调的 `recoverImports()` 换回来，界面提示一次（`web/src/components/settings/ImportNotice.tsx`）。还是换不回来就留着标记、说清旧数据在哪、下次启动再试，这期间不让再导入。
- `backup/` 里还有迁移留的 `<NNNN>-<名字>/` 和升级前的整份备份 `data-v…/`，各清各的，按目录名分开。
- **导出**（`server/backup/export-size.ts`）是一整个 JSON 字符串，V8 一个字符串最多约 5 亿字符（换算成原始数据约 384 MB）：读文件之前先按大小算，装不下回 413，说清楚分几次导出或直接复制数据目录。
- 导出的备份带着数据版本（`dataVersion`，2026-12-23 起）。**比最低升级起点还旧的备份在动数据之前就拒绝**（`server/backup/version.ts` 的 `tooOldBackup`）：有 `dataVersion` 直接比；以前导出的没写，按「新格式里不可能出现」的痕迹认（`tasks/tasks.json`、`tasks/items/`、只有 `.messages.json` 没有 JSONL 的对话、平铺在任务记录上的旧字段、工作流的 `stages`、测试步骤的 `runInParent`），宁可漏认也不误拦。提示另外下载 v0.29.150、用空的数据目录（`AGENT_PANEL_DATA`）启动，在那里导入、重新导出：直接装回旧版会让它读写现在的数据，新字段被剥掉。提升最低升级起点时，把新删掉的迁移对应的痕迹补进去。
- 回归：`server/backup/import.test.ts`。

## 对话文件：追加写的 JSONL（ADR 0060）

- 格式和读写在 `server/tasks/messages-file.ts`：`<id>.messages.jsonl` 一行一条完整消息，同 id 后出现的盖掉前面的（位置不变）。坏行跳过：只坏最后半行照常；中间坏行先复制一份到 `broken/`。
- 写在 `server/tasks/store.ts` 的 `writeMessages`：按 `createStampTracker` 的逐条指纹找出新增和改过的消息，盘上是前缀就追加；删过消息、换过顺序、覆盖记录超过 `max(COMPACT_MIN, 有效内容)`、或关键节点（`now`）时超过有效内容一半，就 `writeTextAtomic` 整份压实。盘上状态在 `server/tasks/messages-state.ts`，和内存里留几份完整对话分开留：对话被挤出内存后，最近 10 分钟写过的照样记着（最多 300 个），同时跑很多个对话时不会互相挤成整份重写。写之前用 `sameOnDisk` 核对文件大小和修改时间，被外面改过、删了，或者不知道盘上什么样时一律整份重写；追加失败也丢掉状态。
- 更早的整份 `.messages.json` 不再读（转换随最低升级起点删了，2026-12-23 起读写分支也删了）。万一数据目录里还有只剩它的对话（以前导进来的很旧的备份），打开时在最后放一条「对话是旧格式」的错误说明（`server/tasks/messages-old.ts`），写清全文在哪个文件、装回哪个版本能转过来，不当成空对话；旧文件原地不动。
- 合并窗口（`MSG_GAP`）照旧保留：它省的是指纹计算和写盘次数，追加写之后单次写便宜了，但流式输出一秒几十次的更新还是要合并。
- 回归：`server/tasks/messages-file.test.ts`、`server/tasks/store.test.ts`。

## 对话专属日志

每个对话在对话文件旁边有一份自己的日志：`tasks/projects/<项目 id>/<对话 id>.log`（聊天在 `tasks/chats/`），由 `server/tasks/log.ts` 的 `taskLog(id, 事件, 字段)` 写，一行一件事：`2026-10-30 09:07:12.123 [收到消息] messageId=… live=true status=running awaitingUser=true`。全局日志（`server/log.ts`）按启动分文件、各对话混在一起且主要记报错；这一份只回答「这个对话经历了什么」，查「消息发出去却没了」这类问题时先看它。

- 记的事件：收到消息（当时的执行位、状态、是否在等下一句）、走了哪条交付路径（等下一句 `wait=ok/none/stale`、插话 `how=steer/notes/held`、卡住重开、新开一轮、执行位被占被拒）、最后「消息已记下 / 消息没有记进对话」、启动 / 执行结束（状态、停止原因）、对话 CLI 进程启动和结束、停下等下一句 / 等子任务及其结束、取消等待、标成卡住、停止（原因）、预热、激活 / 关闭 Agent、用户停止。
- 不记模型输出；消息正文只留开头 80 字，字段超过 200 字截断。写满 2 MB 改名成 `.log.1`（只留一份旧的）。删除对话时连同日志一起删（`task-store` 的 `remove`）。
- 路径由任务存储注册（`setTaskLogPath`），只认内存里已知的对话；写失败吞掉，不影响执行。
- 新加会改变消息去向或对话状态的路径时，同时在这里补一行 `taskLog`。

## 附件落盘：只有图片拷一份进对话目录的 attachments/，其它文件只引用原路径

- 只有图片（`shared/composer.ts` 的 `attachChip` 判出的 image：mime 是 `image/` 或扩展名是 png/jpeg/gif/webp/bmp）由 `server/attachments.ts` 的 `placeAttachments()` 拷进对话目录的 `attachments/`（`<DATA_DIR>/tasks/files/<任务 id>/attachments/`，路径拼法在 `server/task-files.ts` 的 `taskAttachDir`），提示里给的是那里的**绝对路径**：对话目录在任务工作目录之外，`server/exec/runner.ts` 建 `addDirs` 时始终把对话目录放行（Claude Code 的 `--add-dir`）。**项目目录 / worktree 根里不再出现用户发来的图片**。重名时加序号（`note (2).png`），**附件目录里本来就有同名文件时也不覆盖**，同样加序号另起一个名字；同一个源文件再次放置时沿用任务上记的那份，不会越攒越多副本。超过 `MAX_ATTACHMENT_BYTES` 的图片不拷、保留原绝对路径。**其它文件（文本、代码、PDF、压缩包、音视频）一律不拷**，直接把原来的本机绝对路径交给 Agent；上传的文件只有 `~/.agent-panel/uploads/<uuid>/<名字>` 一份。粘贴路径引用的项目内文件（`ref`）和引用原文（`quote`）本来就不拷；已经在工作目录里的文件仍给相对路径，不再复制一份。
- 拷进来的路径记在任务上（`Task.placedAttachments`：源文件绝对路径 → 对话目录 `attachments/` 里的绝对路径，由 `server/tasks/index.ts` 的 `placeInTask` 合并进去）。面板自己的文件不算 Agent 的改动：旧任务的值是任务工作目录里的相对文件名，`server/exec/git.ts` 的 `gitNumstat` / `gitChanges` / `gitSnapshot` / `reviewDiff` 仍按这份名单排除；新任务的绝对路径本来就不在工作目录里，`placedFiles()` 过滤掉，不进名单。旧任务没有 `placedAttachments`：`placedFiles()` 按消息里记的 `attachments/名字` 原样补进名单（仍是按记录推，不是靠前缀猜），升级后当年拷进任务目录的图片也不会重新冒进「更改」列表。旧映射里的相对文件名仍照旧复用，文件不在了才按新规则拷进对话目录。回归：`server/exec/git-ignore.test.ts`、`server/attachments.test.ts` 的排除名单用例。
- 小文件的后台拷贝（`server/uploads.ts` 的 `POST /uploads/copy`、`POST /uploads/discard`）：浏览器选 / 拖 / 粘的文件只有文件名和大小，页面先走 `/uploads/locate` 找回原路径，再让服务端拷一份到 `~/.agent-panel/uploads/<uuid>/<名字>`（和上传同一套命名）。**只接受面板确认过的路径**：`pick` / `resolve` / `locate` 返回时把路径登记进内存里的 `confirmed`（24 小时、最多 5000 条），`/copy` 和 `/discard` 都只认这些路径——不能凭前端传来的一段任意字符串让服务端拷或删本机的文件。拷贝失败（被占用、权限、源文件在查找之后没了）或超过 `MAX_ATTACHMENT_BYTES` 的不在结果里返回，页面降级成引用原路径、不拦发送；`/discard` 只删附件目录里那一个副本目录（`uploadDirOf` 判过在 `UPLOADS_DIR` 下），没确认过的路径不删。回归：`server/uploads-copy.test.ts`。
- 两种形态在提示里的说明由 `shared/task.ts` 的 `withAttachments` 按路径形态写：拷进对话目录的图片给绝对路径，说「图片，本机绝对路径」；工作目录里本来就有的文件（旧任务当年拷进去的、粘贴进来的项目内文件）给相对路径，说「工作目录里的…，相对路径」，免得模型把绝对路径当相对路径去找。
- 用绝对路径的附件在工作目录之外，要放行的目录由 `attachmentAddDirs()` 按附件实际位置算：上传的合并成 uploads 根，粘贴路径引用的文件（`ref`）各自放行它所在的目录，工作目录里的和相对路径不放行。拷进对话目录的图片不用它再算一遍——`server/exec/runner.ts` 建 `addDirs` 时始终把整个对话目录放行。设计会话（`ui-design/server/designs.ts`）也调它，不再固定只放行 `UPLOADS_DIR`（以前 `ref` 引用的、在 worktree 执行时项目原目录里的文件会被挡掉）。实际用到的参数只有 Claude Code 的 `--add-dir`（`shared/clis/claude.json` 里 `each: addDirs` 的那条规则）；Codex 的 `--sandbox` 限制的是写和命令、读文件不受目录白名单限制，Command Code / Pi 的 CLI 定义里没有目录参数（permission 是工具批准模式），所以它们读绝对路径不需要额外参数。
- 源文件被删掉或移走时读不到，附件只保留原路径：CLI 自己报找不到，不静默换成别的路径、也不把附件从消息里去掉——不拷贝的代价就是「源文件没了就读不到」，报错就是如实告知用户。设计会话（`designs.ts` 每轮建临时工作目录、结束后删）仍把附件复制进那个临时目录，因为设计工具按工作目录内的路径找图，和任务附件不是一回事。
- 附件图片的缩略图（`server/thumbnail.ts`，挂在 `/api/uploads/raw` 的 `?w=` 上，`server/uploads.ts`）：消息里的卡片只有 1.25em 见方，却一直取原图（单张 100–300KB）。这里用 `server/image.ts` 已有的 PNG 解码 / 缩放 / 编码，**不引入图片库**：服务端要打成单文件（`scripts/package.mjs` 的 esbuild `bundle`），原生模块带不进去，纯 JS 的 JPEG 解码又要多一份依赖。缩略图缓存在 `<DATA_DIR>/cache/thumbs/<sha1(路径+大小+mtime+宽)>`（按文件大小和 mtime 而不是文件内容算 key，不用为了判断缓存是否新鲜先读一遍原图），同一张图的并发请求只算一次、解码缩放串行做（它是同步计算，一起来会把服务端卡住），响应带 `cache-control: private, max-age=86400`。解不开的格式（JPEG / WebP / 隔行扫描 PNG）和比目标还小的图返回 null，接口退回原图；看大图、复制图片、任务目录里的图（`/uploads/raw/file`）都不带 `w`。回归：`server/thumbnail.test.ts`。
- 回归：`server/attachments.test.ts`（文本/PDF 不拷、图片拷进对话目录的 attachments/、超上限的图片不拷、重名图片加序号、附件目录里已有同名文件不覆盖、同一源文件复用、已在附件目录的不重复拷、旧任务相对文件名复用、`ref` / `quote` 不拷、放行目录的计算）、`server/tasks/text.test.ts`（两种形态的说明）、`server/tasks/trash.test.ts`（永久删除时图片随对话目录清掉）、`server/exec/git-ignore.test.ts`（旧任务的图片不进更改列表和评审差异）、`scripts/e2e/05-workflow-edge.mjs` 的附件段（图片拷进对话目录的 attachments/、提示里给绝对路径、项目根干净、对话目录放行；文本文件不拷、给了原绝对路径）。
