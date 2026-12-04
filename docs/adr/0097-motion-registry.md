# ADR 0097：动效统一走注册表，档位、速度、逐项开关在设置里调

状态：已接受 · 2026-12-04

- 关系：沿用 `index.css` 原有的动效令牌（`--dur-*`、`--ease-*`）和系统「减少动态效果」兜底；设计稿在项目文件 `designs/面板UI风格与动效-设计稿.md`。

## 背景

用户 2026-12-04 要求优化界面风格并补动效。面板已经有弹窗、菜单、折叠、按压这些进出场，但：时长有 15 处左右写死（`duration-150`、`0.35s`……），整体调速调不到；只能跟随系统的「减少动态效果」，面板自己没有开关；页签只有分段切换会滑，列表删除一闪就没，加载时是空白。

## 决策

1. **注册表**：`shared/motion/registry.ts` 登记每一类动效（`popup`、`collapse`、`tabs`、`page`、`list`、`skeleton`、`state`、`press`、`stagger`、`number`、`loops`），每项写从哪一档起开（`lite` / `standard` / `rich`），循环动画标 `loop`。设置 →「外观 → 动效」按它列逐项开关和预览，新加一类动效只登记一项。
2. **设置**：`Appearance.motion`（`shared/motion/settings.ts`）：档位 关闭 / 精简 / 标准（默认）/ 丰富、速度 0.5–1.5、跟随系统（默认开）、循环动画、逐项关掉的 id。`motionOffIds` 是唯一的判定。
3. **落到页面**：`web/src/lib/motion` 把结果写成 html 的 `data-motion`（档位）、`data-motion-off`（关掉的 id）、`--motion-speed`。`--dur-*` 都乘 `--motion-speed`；`web/src/components/ui/motion/motion.css` 的「动效开关」按属性停掉对应动画。JS 起的动画（页签滑块、列表退场、数字滚动）先问 `motionOn(id)`，计时用 `motionMs`。
4. **共用件**（`web/src/components/ui/motion/`，开放给插件）：`useSlideIndicator`（页签条、分段切换共用）、`PageEnter`、`ListPresence`、`Skeleton` / `Loadable`、`NumberRoll`、`useStateSwap`（`StatusPill` 内置）。页面不各写一份动画。
5. **时长只用令牌**：新代码不写 `duration-150`、`0.2s` 这类数字，用 `duration-(--dur-*)` / `var(--dur-*)`；骨架流光这类循环用 `--dur-loop`。

## 后果

- 关闭档下所有动画瞬间完成，加载转圈照转；精简档只留弹出和展开。
- 系统「减少动态效果」仍然生效，设置里可以关掉「跟随系统」。
- 新动效要先登记 id，再写样式和关掉的规则，否则设置里关不掉。

## 同批的风格调整（二期）

- **输入框上方状态条**（用户 2026-12-04 选方案 A「一行摘要」）：计划、待办、放行规则、子任务、子对话、独立分支注册进 `web/src/components/tasks/status-dock/registry.ts`，`StatusDock` 排成一行；最左边「N 件等你」按要紧程度打开子对话。插件要在这里加状态也是注册一项，不在 `ConversationDock` 里另加一行。各项的弹层以整条状态条为基准往上弹。
- 侧栏选中（`nav.selBg` / `selBar`）、运行区子对话合成一块（`row.grouped`）、页签条选中条（`tabBar.indicator` / `barH`）都是「控件样式」里的部件变量，可以改回原来的样子。

## 落地位置（三期）

- 换功能页：`App.tsx` 用 `PageEnter`（按页面种类重放，同一页里换对话不重挂）；淡入用 `backwards` 填充，放完不留 transform，免得页面里 `position: fixed` 的东西错位。
- 侧栏项目对话列表用 `ListPresence`（换项目时整块重挂，不放退场）；侧栏展开 `side-enter`。
- `StatTile`、`CountBadge` 的数字用 `NumberRoll`；`TreeList` 展开后新冒出的行 `stagger-in`（一次超过 40 行不放）；`Progress` 刚走满时 `progress-done` 闪一下成功色；风格库设置页加载时用 `Skeleton`。
- 动效共用件、`web/src/lib/motion`、`shared/motion/registry.ts` 进了插件开放模块清单。
