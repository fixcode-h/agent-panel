# file-index：项目文件索引

- 状态：documented
- 职责：按项目维护只记文件名的索引：按名字找、按文件夹取、跟上改动；文件面板、Agent 的 find（旧名 file_index）、插件共用
- 源码：`server/file-index/`、`shared/file-index/`、`shared/api-contract/file-index.ts`
- 入口：`server/file-index/registry.ts`
- 关键词：文件索引、file_index、按名字找文件、NameTable、fileIndexRoots、ctx.files
- 更新：2026-11-23

为什么这么定见 [ADR 0072](../../adr/0072-project-file-index.md)。这里只写现在怎么工作、怎么接。

## 入口

| 文件                                | 做什么                                                                                                                         |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `shared/file-index/table.ts`        | `NameTable`：目录表 + 文件名，`find` / `list` / `glob` / 落盘行                                                                |
| `shared/file-index/rules.ts`        | 排除规则：目录名任意层、带斜杠的按路径通配，Windows 不分大小写                                                                 |
| `shared/file-index/types.ts`        | 项目设置 `FileIndexSettings`（默认值）、状态、查询结果                                                                         |
| `server/file-index/registry.ts`     | 按项目算根清单（项目、文档根、额外目录、插件报的），同根共用 `IndexUnit`，空闲卸下，推状态                                     |
| `server/file-index/unit.ts`         | 一个根：读回落盘或全量建、目录核对、系统通知、touch、写盘                                                                      |
| `server/file-index/api.ts`          | `/api/file-index`（数据页）和 `/api/projects/:id/file-index…`（状态卡、查、核对、重建）                                        |
| `server/file-index/agent-tool.ts`   | `find` 工具找文件那一半（旧名 `file_index`）的服务端：等索引、分页、4000 字上限、独立分支现场核对                              |
| `server/file-index/plugin-files.ts` | 插件接口 16 的 `ctx.files`                                                                                                     |
| `server/file-index/indexed.ts`      | 开放给插件的帮助函数：`readyIndex`（等就绪最多 3 秒）、`indexedTree`（带 ext 取整棵、换相对路径）、`indexedDirs`、`extsOfGlob` |
| `server/plugins/file-roots.ts`      | 问打开了的插件要 `fileIndexRoots`                                                                                              |

## 怎么用

- 服务端代码：`projectIndex(projectId)` 拿到 `ProjectIndex`（关着返回 undefined，调用方走老路）；先 `ready(ms)` 再 `find` / `list`。项目里的路径是相对项目根的写法，其他根是绝对路径。
- 自己写了文件：`touchFiles([绝对路径], 'panel')`，返回时已经进索引。
- 插件：用开放模块 `server/file-index/indexed.ts` 的 `indexedTree(ctx.files, root, { ext })` / `indexedDirs`，取不到（旧面板、关了索引、没建好）返回 undefined 时退回自己走目录；写了文件 `touchIndexed(ctx.files, [...])`。不要自己再写一份等就绪、换相对路径的适配（UE、表格以前各有一份）。
- 取整棵子树一定带 `ext` 或 `dirsOnly`：大项目整棵几十万个路径，几个请求一起就是几个 GB（2026-11-23 面板内存耗尽）。表格的列表另有 `list-index.ts` 记修改时间和大小（索引只记名字），不是重复。

## 注意

- 索引不收排除目录：要找那里的文件直接读目录，不要因此去掉排除。
- 按文件夹取会现场核对那一层；按名字找用的是上次核对的结果。没有系统通知的根太久没核对会在后台补核对；有系统通知的根不定时核对。
- 系统通知只同步增删和改名：`change`（只改内容）的事件直接跳过，索引只记文件名和位置。「增量更新」和 Agent 不带目录的 refresh 在通知正常时只等积压的那批落定，不逐个目录核对；没在盯、通知漏了才按目录核对（用户 2026-12-03：28 万个目录的 P4 项目以前每 10 分钟全核对一遍）。
- 不再问 P4 sync 到哪（以前 `p4 changes -m1 ...#have` 在两百万文件的工作区要等到超时，核对进度一直停在 0，sync 过还把全部目录重读一遍）：sync 增删文件会改目录修改时间，按目录核对就能补上。
- 系统通知溢出（Windows 上编译、P4 sync、编辑器开着往 Intermediate / Saved 写时常有，事件不带文件名）不马上整体核对：等 30 秒没有新的溢出、且离上次核对至少隔上次耗时的 5 倍再核对一次；监听断了（出错）核对完重新盯。整体核对报进度（`progress.expect` 是总步数），侧栏和状态卡画百分比（用户 2026-11-27 报侧栏一直「正在核对文件索引」）。
- 关掉（改设置、空闲卸下、清理）是真的停：`IndexUnit.close()` 发停止信号，正在建、读回、核对的都尽快停，之后不再盯、不再写盘。手里还留着旧 `ProjectIndex` 的调用方照样能查，内容停在关掉那一刻；没建好就关掉的，`ready()` 返回 false、`closed` 为 true，要重新 `projectIndex()` 取。`closeAll()` 只给清理用，不写没落盘的改动。
