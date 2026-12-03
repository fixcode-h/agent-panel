# ADR 0096：插件的对话类型

状态：已接受 · 2026-12-03

- 关系：在插件系统（[0059](./0059-plugin-system.md)）上加插件接口 23（空对话的 `Empty` 槽是接口 24）；做法参照 Blender 模型设计页嵌 `TaskView`（插件对话 `task.plugin`）。

## 背景

UI 设计插件自己起 CLI、自己存聊天记录、自己画对话框，和面板的对话是两套：引用、附件、模型选择、插话、停止、运行状态都要再做一遍，还经常跟不上。用户 2026-12-03 定：「UI 设计也是对话，只是类型不同」，直接复用面板的对话；插件不经 AI 的活（直出原画、切图、拆解图）也要算进对话的运行状态；UI 设计对话用专门的角色，不允许切换。

## 决策

1. **对话类型归插件**：`task.plugin` 以 `<插件 id>.` 开头的对话归这个插件。插件经 `PluginServerContext.tasks`（`server/plugins/plugin-tasks.ts`）能建对话（不开始执行，可带迁移过来的旧消息）、写一行说明（系统消息，出错带提醒）、替用户发话（走 `POST /tasks/:id/messages`，插话和排队照面板的规矩）。只能碰自己的对话。
2. **插件的活算运行状态**：`tasks.busy(taskId, job, onStop)` 把活登记成对话的作业，进 `live.jobs`（`server/tasks/live.ts`）。于是对话状态是「等结果」，运行区列出来（行首写插件名、后面写进度，`PluginJobRow`），停止按钮和整条对话的停止都会调插件的 `onStop`。作业只在内存里，面板重启后插件的活本来也没了。
3. **固定角色**：清单 `taskModes: [{ id, agent }]` 登记对话类型和它用的插件角色（按来源 `builtin:<key>` 找本机副本）。新建对话（界面上的、插件建的）都按它填角色，`PATCH` 换角色时拦住；角色被删或停用时新建报错并说怎么装回来。
4. **输入框挂插件控件**：网页插件登记 `conversationKits`（`web/src/plugins/sdk.ts` 的 `ConversationKit`）：`Toolbar` 放在输入框下面一行、`Above` 放在输入框上方、`placeholder` 改提示、`beforeSend` 在发出前处理（可以改写这句话、或者整句自己接走不进对话）。对话还没有消息时消息区放插件的 `Empty`（接口 24，`view/ConversationEmpty.tsx`，例如 UI 设计的预设示例），它拿到的 `fill(text)` 只把话填进输入框并聚焦、不发送，让用户改了再发。
5. **一轮结束的回调**：`PluginRunTools.onEnd({ aborted })`，插件在 AI 这一轮结束后接着做自己的事（例如 UI 设计出完设计稿再出图）。

## 后果

- 插件的对话页直接用 `ui.TaskView`，模型、引用、附件、插话、停止、上下文圆环都跟着面板走，插件不再自己调 CLI。
- 插件对话的项目为空（和 Blender 模型设计一样在 Chat 模式下），侧栏和对话列表按插件页的 `taskPlugin` 隐藏，只在插件页里看。
- 作业不落盘：面板重启后「等结果」消失，插件要自己把没做完的活标成失败。
