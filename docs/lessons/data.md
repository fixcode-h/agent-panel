---
paths: shared/schema.ts, shared/task.ts, shared/data.ts, shared/settings.ts, server/store.ts, server/*store*.ts, server/settings*.ts, server/tasks/**, server/update/**, server/data.ts, server/backup/**, scripts/package.mjs, web/src/lib/api.ts
---

# 数据结构、存储、升级兼容和出包

## 新字段要让旧数据保持旧行为

- 规则：给 schema 加字段时想清楚旧数据读进来是什么默认值，必要时按「新字段出现之前的数据当作已经……」处理，并加读旧数据的测试。迁移要幂等。
- 起因：840b871，加 `turnSeenAt` 后升级用户的旧会话全部亮成未读。
- 防线：`server/tasks/store.test.ts` 这类读旧数据的用例。

## 持久化设置项的默认值变更要迁移旧默认值

- 规则：改 `Settings` 里已有字段的默认值时，在读取设置的地方（`server/settings.ts` 的 `getSettings`）把「正好等于旧默认值」的存量值改成新默认值并写回，用户显式设过其他值的不动；不迁移的话老用户升级后拿不到新默认值。同时删干净旧字段在 schema、接口和界面里的读写，旧数据靠 zod 剥离未知字段兼容，并补一条读旧文件的迁移测试。
- 起因：2026-10-24 后台命令并发默认值 16 改 64，`backgroundLimit` 不做迁移时老设置里的 16 会一直被当成新默认值；同一次改动去掉的 `childConcurrency`、`childLimit` 也要能被旧文件读到而不报错。
- 防线：`server/settings-migrate.test.ts`。

## 加字段时配套改动一次提交全

- 规则：一个字段通常要同时改 `shared/schema.ts`、任务快照（`shared/task.ts`）、接口（`server/`、`web/src/lib/api.ts`）和英文词典。提交前 `git status` 确认新文件都 add 了。
- 起因：834da58、22d2481，漏提交模块导致 typecheck 和构建失败；434c940，插入的内容落在对象闭合括号之后。
- 防线：`npm run typecheck`、`npm run build`。

## 清掉任务上的字段写 undefined，不用 delete

- 规则：要清掉 Task 上的可选字段（`wrapRequest`、`rewind` 这类）时写 `x.field = undefined`，不要 `delete x.field`：只改几个字段的写法（`store.updateMeta`、不带 `messages` 的 `store.update`）是把传入的字段盖上去，删掉的键盖不掉旧值，落盘后还是原样。带完整对话的整份写回会把少了的键一起清掉，但写的时候往往看不出最后走哪条，统一写 undefined。由 `scripts/rules-check.mjs` 拦（确实不是 Task 的对象在行尾写 `delete-ok: 原因`）。
- 起因：2026-10-24 用户导出的对话里 7 个已完成的子对话都挂着 `wrapRequest: merging`；叫醒后 submit_merge 一直被拒「父对话正在合并你的分支」（真实 Pi 复现）。
- 防线：`scripts/real-cli/pi-handoff.mjs` 的「叫醒后再请求收尾」；规则检查第 6 条。

## 记住用户选择的字段：同一个提交里要有写入点和断言写入的测试

- 规则：schema 里加「记住用户的选择 / 回答」这类状态字段时，同一个提交里要有非测试代码的写入点和断言写入的测试，只加读的地方等于功能没做；分步落地时在提交说明写清还差哪一半。写入落在用户真正做出选择的那一处（如 `answerRequest`），关掉、作废、自动作答都不写。
- 起因：c5e5c5d8 加了 `Task.remotePush`（「对话记住用户的推送选择」）却一直没有写入点，之后几个提交只加了读，推送授权每轮都按「没回答」算。
- 防线：`server/exec/panel-requests.test.ts`。

## 整体替换用户数据：先把新的写好核对过再改名换上，旧的留一份

- 规则：导入、恢复、批量重写这类「用新的整份换掉旧的」，不先 `rm` 再写。先写到数据目录里的临时位置、核对过，再改名换上；哪一步失败都能改名换回来；做到哪一步写进一个标记文件，面板中途退出时下次启动按它换回来。换下来的旧数据留几份、告诉用户在哪。一次要拼成一个大字符串的（导出），先算大小再读。
- 起因：2026-12-23 排查，导入备份先删掉现有数据再逐个写，写到一半失败（文件被占用、磁盘满）旧数据已经没了；数据大于约 384 MB 时导出只报「Invalid string length」。
- 防线：`server/backup/import.test.ts`（每一步改名都试一遍失败和中途退出）。

## 换掉整份数据时，把跟着旧数据走的东西一起想到：内存副本、会清理的文件、版本标记

- 规则：换数据不重启面板，所以数据目录里会被换掉的文件（`settings.json`、`config/`、`projects/`、`tasks/`）在内存里留了副本的，都用 `server/store.ts` 的 `onReset` 登记怎么丢掉；只写「测试用」的重置函数等于没登记，换完照旧按老的走，下一次保存还把它写回去。
- 规则：给用户「能换回来」的承诺，就查一遍启动时和每小时的清理会不会删掉只有旧数据在用的东西（附件、独立目录）；已经发出去的旧版本也会清，改不了它，就在换之前把这些一起另存。
- 规则：同一份数据的版本号和内容可能对不上（`olderWriter`：旧程序写过旧格式），每个「从哪一版起跑迁移」的地方都走 `migrateFrom`，不直接拿 `version`。
- 规则：反过来，记着数据目录外面现在是什么样的账本（技能装到了哪些 Agent、写过哪些 CLI 配置）不能跟着换，登记进 `server/backup/machine-files.ts` 的 `MACHINE_FILES`；本机没有这份账本时，备份里能按内容核对上的几条才接用。「一次性的清理做过没有」不是账本：程序也跟着换（退回旧版本）时不能沿用，旧程序会把清掉的再放回去（241c3f1a7 一起留下了，更新回来就不再清），登记进同一个文件的 `CLEANUP_MARKS`。
- 起因：c0cda7492 加了退回、还原、换回来三条不重启的路：七个模块的内存副本没登记；旧程序启动时把升级后传的图清掉，对话换回来图打不开；换回来时按版本号起跑，旧程序写的对话没转换。
- 防线：`server/backup/caches.test.ts`、`server/update/data-choice.test.ts`；新加的内存副本登记没登记靠人工。
