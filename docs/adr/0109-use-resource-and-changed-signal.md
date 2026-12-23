# ADR 0109：页面取数据统一用 useResource，数据变了由服务端通知

状态：已接受（用户 2026-12-18 定「按推荐的来」：前端数据层做 `useResource`，不引新库） · 2026-12-18

- 影响范围：`web/src/lib/api/use-resource.ts`、`web/src/lib/api/resource-core.ts`（新）、`web/src/lib/live/changed.ts`（新）、`web/src/lib/live/page-stream.ts`（`subscribePage`）、`shared/live/changed.ts`（新）、`server/page-events.ts`（`resourceChanged`）、`server/tasks/page-feed.ts`、`server/store.ts`（`createCollection` 的写后回调）。
- 关系：接着 ADR 0062（接口契约）、ADR 0063（对话的运行时状态由服务端算好推给页面）。
- 设计稿：「授权体系优化与重构设计」（2026-12-18）第六期，对应问题 G2、G8、G9。

## 背景

页面取数据没有统一写法：每个组件各写一遍「`useEffect` 里调接口、`then` 里 `setState`、`catch` 里弹提示」。先发的请求后回来盖掉新数据、卸载后还在 `setState`、事件流断线重连后不补取，这些细节各处处理得不一样，有的处理了有的没有。

要跟着服务端变化的数据，除了对话本身有推送，其余大多靠组件里的 `setInterval` 定时拉接口（结构检查记了 24 处）。计划页每 30 秒、名下的工作流运行每 3 秒、总览的 Bug 列表每 15 秒，页面开着就一直在问，变化还要等到下一次才看得到。

## 决策

1. **取数据用 `useResource(load, opts)`**。它记着数据、加载中和出错，只认最后一次请求的结果；`deps` 变了丢掉旧数据重取；`reload()` 做完操作后重取，`set()` 把操作接口返回的新值直接换上。纯逻辑在 `resource-core.ts`（不依赖 React，有单测），hook 只是把它接到组件上。
2. **要跟着服务端变的数据，两种推送选一种，都挂在页面事件流那一条连接上**：
   - 数据小、变得勤的（后台作业、文件索引状态、本机程序提醒）：服务端把整份推过来，`push: { event, take }` 直接换上。这是已有的做法，现在收进 `useResource`。
   - 其余的：服务端只发一条「这一类数据变了」的通知（`{ type: 'changed', what, keys? }`），页面里用到的地方重新取。`changed: 'schedules'` 或 `changed: { what: 'flow-runs', key: 父对话 id }`。有哪几类登记在 `shared/live/changed.ts`，服务端在数据写完的地方调 `resourceChanged(what, keys?)`。
3. **断线重连后补取一次**：断开期间的推送和通知已经丢了，`subscribePage` 在重连上时回调，两种推送都靠它补。
4. **时钟不算轮询**：「几分钟后执行」「等了多久」这类按当前时间算的显示用 `useNow(active, everyMs)` 让时间往前走，不去服务端取数据。

第一批改了四处：计划页、计划出问题的提醒（`schedules`，集合每次写盘后通知）、父对话名下的工作流运行（`flow-runs`）、总览的 Bug 列表（`bugs`）。后两类没有单一的写入点，由全局事件流每秒那一次比较顺带算指纹（`server/tasks/page-feed.ts`），变了才发通知。

后来加的：父对话页的子对话列表（`children`，keys 是父对话 id）。记录和进程、后台命令的变化同样由全局事件流比指纹，同一个父对话最密 3 秒通知一次（正在跑的子对话每次存盘都算变）；独立分支的 git 结果是后台补的，补到并且和上次不一样时由 `server/worktree-cache.ts` 的 `onChange` 单独通知。面板看不到的变化（用户在终端里自己提交、合并）等页面重新可见时取一次。

全局设置（`settings`，2026-12-23）：存好就通知，每个打开的页面重新取一份。它不在 `useResource` 里，由 `web/src/lib/data-load/settings.ts` 管：自己的改动还在路上时取回来的可能是旧的，要等落定再取。

## 没选的做法

- **引入 TanStack Query / SWR**：它们解决的是同一件事，但面板的数据一半以上要跟着服务端推送变，缓存失效要自己接到事件流上，接完之后用到的只是它们很小的一部分；多一个依赖、多一套要全员学的概念，换来的不多。（用户 2026-12-18 定不引新库。）
- **每类数据都推整份**：计划、Bug 列表带着运行记录和诊断，整份推给所有打开的页面太大，而多数页面并没有在看它们。只发通知，谁在看谁取。
- **一步到位把所有组件都改掉**：两百多处取数、二十多处轮询，一次改完没法逐处实测。分批改，结构检查的 `intervals`、`requests` 基线只许变小。

## 后果

- 新写的组件不再手写取数的 `useEffect`，也不再加 `setInterval` 拉接口；老的分批迁，没迁的照常能用。
- 加一类「变了重取」的数据要做三件事：在 `shared/live/changed.ts` 登记名字、服务端在写完的地方调 `resourceChanged`、页面用 `changed`。忘了第二件页面就不会更新，所以界面检查里要有一步「别处改了、页面跟上」（`scripts/ui/08-misc.mjs` 的计划和 Bug 视图各有一步）。
- 通知是「至少一次」：同一次改动可能触发不止一次重取（集合写了两次盘就通知两次）。重取是幂等的，过期的响应由 `resource-core` 丢掉。
- 事件流连不上时这些数据不会自己更新，直到重连补取；对话列表另有连不上时退回轮询的兜底（`web/src/lib/data.tsx`），这里没有加，因为它们不是随时要看的数据。
