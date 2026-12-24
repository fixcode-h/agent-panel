---
name: lua-architecture
description: 写或改 Lua 代码（含 UnLua、游戏项目自有的 Lua 框架）时的结构和状态规则：一个系统拆成门面 + 职责文件（流程、表现、排程各自一个文件，构造时 New(self) 接进来），一次会话 / 一局的数据收成会话对象一处新建一处丢弃，流程用状态枚举 + 转移表代替一串布尔标记，定时器、日志前缀这类通用设施用项目共用的，修时序 Bug 先看状态模型。排版、注释、类成员声明、日志格式见 lua-code-style。
user-invocable: true
compatibility: 离开 Agent 面板也能用
metadata:
  agent-panel: standalone
---

# Lua 结构与状态

讲一个 Lua 系统**分成几个文件、状态怎么放**。排版、注释、`---@class` / `---@field`、日志格式、生命周期清理和热重载见 `lua-code-style`；通用原则见 `coding-standards` 第二节。项目已有的基类、`require` 路径、类创建方式（`Class()`、`UnLua.Class()`、项目自己的 `MakeClass`）一律照项目来。

## 先看项目怎么拆

动手前看同一个目录、同类系统（同一个基类的其他子类）是怎么组织的：有没有拆出 `XxxLogic`、`XxxScenario`、`XxxMediator` 这类文件、共用的定时器 / 日志 / 配置读取在哪。照着最近的同类拆；项目里还没有先例时按下面做，并把定下的拆法写回项目 `AGENTS.md`。

## 门面 + 职责文件

系统主文件（挂在框架上的那个类）只做门面：

- 框架回调（初始化、激活、反激活、卸载）和对外接口；
- 把事件分给职责文件，自己不实现流程细节。

每一块职责一个文件，构造时接进来，照项目已有的写法（常见是 `X.New(self)`，把宿主传进去）：

```lua
-- 门面
function MySystem:OnConstruct()
    self.Session = nil
    self.Flow = RoundFlow.New(self)
    self.Presentation = Presentation.New(self)
end

function MySystem:StartGameplay(ConfigID)
    if self.Session ~= nil then
        return false
    end
    self.Session = Session.New(self:GetConfig(ConfigID))
    self.Flow:Start(self.Session)
    return true
end
```

常见的切法（按实际有的职责取，不为拆而拆）：

| 职责                                 | 文件                                                        |
| ------------------------------------ | ----------------------------------------------------------- |
| 回合 / 阶段推进、规则判定            | `XxxFlow` / `XxxRoundLogic`（规则判定尽量写成纯函数，好测） |
| 相机、显隐、特效、时间缩放这类表现   | `XxxPresentation`                                           |
| 和外部系统的进出（启动器、剧情、UI） | `XxxActivation` / `XxxScenario`                             |
| 延时排程（某事播完再做某事）         | 用项目的定时器组；排程逻辑多时单独一个文件                  |
| 一局的数据                           | `XxxSession`                                                |

职责文件之间不互相 `require` 对方的内部，通过门面或会话对象交换数据；依赖方向是门面 → 职责文件 → 通用设施。

## 会话对象

一局、一次交互、一次请求的数据放进一张表，开始时新建、结束时整体丢掉：

```lua
-- 错：同一组字段在构造、开始、每回合、退出四处各复位一遍，加一个字段要改四处，漏一处就是跨局 Bug
self.RoundIndex = 0
self.bRewardPending = false
self.AnimDuration = 0

-- 对
function Session.New(Config)
    return { Config = Config, RoundIndex = 0, Phase = Phase.None, Pending = {} }
end
-- 结束：self.Session = nil
```

系统对象上只留跨局的东西（注册句柄、子模块引用）。异步回调回来先看 `self.Session` 还是不是发起时那一个，不是就忽略。

## 状态枚举 + 转移表

几个布尔描述同一件事的不同阶段（`bWaiting`、`bSent`、`bFinished`、`bPending`）时，换成一个状态字段：

```lua
---@enum ActivationState
local ActivationState = { Idle = 1, Activating = 2, Active = 3, HandingOff = 4, Exiting = 5 }

-- 哪个状态下允许哪个事件，转到哪
local Transitions = {
    [ActivationState.Idle] = { Request = ActivationState.Activating },
    [ActivationState.Activating] = { Started = ActivationState.Active, Exit = ActivationState.Exiting },
    [ActivationState.Active] = { HandOff = ActivationState.HandingOff, Exit = ActivationState.Exiting },
}

function Activation:Fire(Event)
    local Next = Transitions[self.State] and Transitions[self.State][Event]
    if Next == nil then
        -- 非法转移只记日志：回调晚到、重复触发都落在这里，不用每个回调手写守卫
        LogWarn("[Launcher] Activation=>Fire  当前状态不接受这个事件 Event=" .. tostring(Event) .. " State=" .. tostring(self.State))
        return false
    end
    self.State = Next
    return true
end
```

- 转移表就是这块逻辑的说明书：新增一种情况先改表，再写进入新状态时做的事。
- 一个系统里有几条互相独立的流程（启动器生命周期、回合阶段），各自一个状态字段，不合成一个大枚举。

## 通用设施不写在业务里

- **定时器**：用项目的定时器 / 计时组；没有就做一个共用的（按键登记、同名覆盖、整组清空、宿主销毁时自动停），放在公共目录，不在某个系统里自己维护 `Timers` 表和 Tick。定时器键写成常量表。
- **日志**：项目已有构造时就带好前缀的 logger 就用它，调用处只写内容；没有就按 `lua-code-style` 的格式每行手写前缀，不为这个新写一层包装。
- **魔法值**：接口的类型码（例：时间缩放类型 `2`）用项目枚举或本模块常量表，不靠注释解释数字。

## 修时序 Bug

现象是「某个回调晚到 / 重复到、某个状态没复位、退出时卡住」时：

1. 先看这条流程有没有状态字段和转移表；没有、靠布尔组合判断的，根因多半在这里；
2. 修法是「再加一个布尔」的，改成把这块收成状态字段 + 转移表再修，在方案里写清动了哪块结构；
3. 只是漏了一个判断、一处清理的，照常小改。

## 自检

- [ ] 新加的东西属于门面还是某个职责文件？新职责有自己的文件了吗？
- [ ] 一局的数据是不是在会话对象里，一处新建、一处丢弃？
- [ ] 有没有新加的布尔其实是某条流程的阶段？
- [ ] 定时器、日志前缀、配置读取用的是项目共用的吗？
