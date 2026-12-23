# jobs：后台作业

- 状态：documented
- 职责：登记面板和插件里能跑一阵子的事（编译、安装、下载、扫描），推送状态，侧栏底部一处看全、看日志、取消
- 源码：`server/jobs/`、`shared/jobs/`
- 入口：`server/jobs/registry.ts`、`server/jobs/api.ts`、`web/src/lib/live/bg-jobs.ts`、`web/src/components/layout/sidebar/BgJobsSidebarStatus.tsx`
- 关键词：后台任务、作业、进度、取消、startJob、bg-jobs、侧栏底部
- 更新：2026-12-23

为什么这么定见 [ADR 0075](../../adr/0075-background-jobs.md)。

## 怎么用

- 服务端（面板或插件经开放模块）：`const job = startJob({ source: 'ue', projectId, kind: 'build', title, cancel })`，跑的时候 `job.log(...)`、`job.progress({ phase, done, total })`，结束 `job.end(ok, info)`。取消时面板调 `cancel`，调用方照常 `end`，状态会记成已取消；在自己页面上取消的用 `end('canceled')`。小工具起的写上 `tool`，「后台任务」里能点过去。
- 取消不了时 `cancelJob` 返回的 `info` 是给用户看的一句话（没有这条、已经结束、现在不能停的原因），页面和插件直接显示。`cancel` 抛错（结束不了进程）时作业还算在跑，「取消」还能再点。
- 做到一半停不下来：`job.cancelable(undefined, 原因)`，界面写原因代替「取消」；又能停了再给一个取消函数。
- 面板要重启（更新、退回）：正在跑的会列给用户，默认等它们做完（`server/update/wait.ts`）；用户不等时 `stopJobsForRestart()` 按 `cancel` 停。重启后自己会接着做、下了一半能续的，另给 `beforeRestart`，免得当成用户不要了。
- 小工具里分几步做的事（部署、安装）用 `server/tools/step-job.ts` 的 `stepJobs()`，不另写一份：登记、步骤状态、取消、收尾都有，步骤上写 `noCancel` 就从那一步起不给取消。
- 网页：`useBgJobs()` 拿整份（已排序：跑着的在前）；侧栏底部（小工具页是工具列表底部）的 `BgJobsSidebarStatus` 和「后台任务」弹窗已经接好，别的页面要显示同一份就用这个 hook，不另取。
- 演示版：web/src/lib/demo/demo-bg-jobs.ts（已删）。

## 谁在用

- UE 插件：编译、安装（`ue/server/jobs.ts` 镜像过来）。
- 小工具：GitHub 加速下载、frp（部署、同步、下载）、程序走代理（装、卸接管组件）、百度网盘下载。
- 语音、朗读模型和本机生图的安装下载，CLI 安装和卸载。
