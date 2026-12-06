---
name: ts-architecture
description: 写或改 TypeScript / JavaScript（含 React、Node 服务端）时的结构规则：按功能分目录、一个文件一个职责、index 只做导出，前后端共用的类型和校验放共享目录（zod 等 schema 一份推导类型），外部数据在入口解析一次；同类情况写成注册表 Record 加遍历而不是 switch；流程状态用联合类型 + 转移表，穷尽检查；React 组件只管展示、数据和副作用进 hooks、派生值用计算不用 effect 同步；I/O 和纯逻辑分开。格式和 lint 跟项目配置。
user-invocable: true
compatibility: 离开 Agent 面板也能用
metadata:
  agent-panel: standalone
---

# TypeScript 结构

讲 TS / JS 代码**放在哪、类型怎么表达约束、状态怎么组织**。通用原则见 `coding-standards` 第二节；格式、lint、命名跟项目的配置（eslint / oxlint / prettier / tsconfig）。项目根的 `AGENTS.md` 写了目录约定和结构检查的，照它做。

## 目录和文件

- 按功能（领域）分目录，不按技术类型（不要一个 `utils/` 装所有东西、一个 `types.ts` 装所有类型）。目录里的 `index.ts` 只做导出，不写逻辑。
- 一个文件一个职责：一个模块的公开函数、一个组件、一组强相关的辅助。新职责（新的接口处理、新的数据来源、新的面板）新建文件，原文件只加导入和一两行接线。
- 依赖方向：界面 → 业务逻辑 → 数据 / 平台。纯逻辑不 import 框架、文件系统、网络；I/O 在边界层。
- 前后端共用的东西（类型、校验、常量、纯逻辑）放共享目录，两边都从那里 import，不各写一份。

## 类型表达约束

- 外部数据（请求体、文件、存储、第三方返回）在入口用 schema（zod、valibot……）解析一次，类型从 schema 推导（`z.infer`），内部信任类型，不层层判空。
- 有限取值用字面量联合或 `as const` 表推导，不用裸 `string`；`switch` 里用 `never` 做穷尽检查，新增一种取值编译器会指出漏改的地方。
- 互斥状态用可辨识联合（`{ kind: 'loading' } | { kind: 'done'; data: T } | { kind: 'error'; message: string }`），不用几个可选字段加布尔组合。
- 不用 `any`；确实不知道的用 `unknown` 再收窄。

## 注册表代替分支

```ts
// 错：每加一种格式要改这里、类型、文案三处
function render(kind: string) {
  if (kind === 'md') return renderMd()
  if (kind === 'html') return renderHtml()
}

// 对：一种一行，调用方遍历
export const RENDERERS = { md: renderMd, html: renderHtml } satisfies Record<string, Renderer>
export type RenderKind = keyof typeof RENDERERS
```

注册表的条目定义成接口（`id`、显示名、处理函数、可选能力），重复 id 在启动时报错。

## 状态

- 一条流程的阶段用一个联合类型字段 + 转移表（`Record<State, Partial<Record<Event, State>>>`），事件进来查表；不合法的转移记日志后忽略。
- 一次会话的数据收进一个对象，开始时新建、结束时丢掉；模块级可变变量只用于真正全局的东西。

## React

- 组件只管展示和交互；取数、订阅、副作用放自定义 hook，复杂逻辑放纯函数（好测）。
- 能从 props / state 算出来的值直接算（必要时 `useMemo`），不用 `useEffect` 把一个 state 同步成另一个。
- 一个组件文件长成几块独立区域时，按区域拆子组件；共用的控件放项目的组件库目录，不在页面里各写一份。
- 列表 key 用稳定 id，不用下标。

## Node 服务端

- 路由 / 处理函数只做解析参数、调业务、组装响应；业务逻辑放领域模块。
- 外部进程、文件监听、定时任务走项目统一的入口，退出时清理。
- 错误带上下文抛出，在边界统一转成响应，不吞。

## 自检

- [ ] 新加的东西在对的目录、自己的文件里吗？
- [ ] 外部数据在入口解析了吗？新增取值有穷尽检查兜底吗？
- [ ] 有没有新的 `switch (kind)` 该写成注册表？
- [ ] 有没有新的布尔组合该写成可辨识联合或状态字段？
