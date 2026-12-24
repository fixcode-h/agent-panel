---
name: lua-code-style
description: 写或改 Lua 代码（含 UnLua、游戏项目自有的 Lua 框架）时使用：一个系统怎么拆成门面加职责文件、一局的数据和流程状态怎么放、类成员声明、注释、换行、什么时候判空、性能热路径、日志格式。不用于 C++ 和 C#。
user-invocable: true
compatibility: 离开 Agent 面板也能用
metadata:
  agent-panel: standalone
---

# Lua 代码风格和结构

只约束新增和改到的代码，不批量重排旧代码；改到的类新加成员时，把这个成员补进 `---@field`。缩进、命名、引号、类的创建方式（`Class()`、`UnLua.Class()`、`_SP.MakeClass`……）、私有成员前缀跟所在项目。

## 类定义

- 文件顶部 `---@class 类名 : 父类`，下面一行一个 `---@field 名字 类型 一句中文说明`，列全这个类用到的**所有 `self.xxx`**。方法里不出现没声明过的成员；新加成员先补声明。成员说明写在 `---@field` 上，不写在构造函数里。
- 初值只在构造 / `Init`（项目的叫法）里赋，别的方法里不第一次创建成员。UnLua 绑定的蓝图变量、C++ 属性不重复声明，只声明 Lua 侧新加的。
- 文件顺序：`require` 和本地化的常用函数 → `---@class` / `---@field` → 类表 → 常量和 `---@enum` → 构造 / Init → 生命周期回调 → 对外方法 → 私有方法和 `local function` → `return 类表`。不用 `-----` 横幅分段。

```lua
---@class ZoneMgr
---@field State ZoneState 当前阶段
---@field Session ZoneSession|nil 本次进入区域的数据，离开时清掉
---@field private _EnterCount integer 进过几次，跨局保留
local ZoneMgr = Class("ZoneMgr")

---@enum ZoneState
local ZoneState = { Idle = 0, Entering = 1, Inside = 2, Leaving = 3 }
```

## 结构：门面 + 职责文件

动手前先看同目录、同一个基类的其他系统怎么拆（有没有 `XxxLogic`、`XxxScenario`、`XxxMediator`，共用的定时器、日志、配置读取在哪），照最近的同类拆；没有先例时按下面做，并把拆法写回项目 `AGENTS.md`。

- 挂在框架上的主文件只做门面：框架回调、对外接口、把事件分给职责文件，不写流程细节。
- 一块职责一个文件，构造时 `New(self)` 接进来；文件之间不 `require` 对方内部，经门面或会话对象交换数据，依赖只朝「门面 → 职责文件 → 通用设施」。按实际有的职责取，不为拆而拆：

| 职责                               | 文件                                             |
| ---------------------------------- | ------------------------------------------------ |
| 回合 / 阶段推进、规则判定          | `XxxFlow`、`XxxRoundLogic`（规则尽量写成纯函数） |
| 相机、显隐、特效、时间缩放这类表现 | `XxxPresentation`                                |
| 和启动器、剧情、UI 的进出          | `XxxActivation`、`XxxScenario`                   |
| 一局的数据                         | `XxxSession`                                     |
| 延时排程                           | 用项目的定时器组，排程逻辑多时单独一个文件       |

```lua
function MySystem:OnConstruct()
    self.Session = nil
    self.Flow = RoundFlow.New(self)
    self.Presentation = Presentation.New(self)
end

--- 开始一局：一局的数据只在这里新建，结束时 self.Session = nil
---@param configId integer
---@return boolean
function MySystem:StartGameplay(configId)
    if self.Session then
        return false
    end
    self.Session = Session.New(self:GetConfig(configId))
    self.Flow:Start(self.Session)
    return true
end
```

## 状态

- **一局 / 一次会话的数据收进会话对象**（`self.Session`）：开始时新建，结束时置 `nil` 整体丢掉，不在构造、开局、每回合、退出几处各复位一遍，漏一处就是跨局 Bug。系统对象上只留跨局的东西（注册句柄、子模块引用）。异步回调回来先看 `self.Session` 还是不是发起时那一个，不是就忽略。
- **同一条流程的阶段用一个状态字段**（`---@enum`）+ 一张转移表，不用 `bWaiting`、`bSent`、`bFinished` 几个布尔拼。几条互相独立的流程各自一个状态字段，不合成一个大枚举。
- 修「回调晚到 / 重复到、状态没复位、退出时卡住」这类 Bug，先看这条流程有没有转移表；修法是再加一个布尔的，改成状态字段 + 转移表再修。只是漏了一个判断、一处清理的照常小改。

```lua
-- 哪个状态下允许哪个事件，转到哪；新增一种情况先改表
local Transitions = {
    [ZoneState.Idle] = { Enter = ZoneState.Entering },
    [ZoneState.Entering] = { Arrived = ZoneState.Inside, Leave = ZoneState.Leaving },
    [ZoneState.Inside] = { Leave = ZoneState.Leaving },
    [ZoneState.Leaving] = { Left = ZoneState.Idle },
}

function ZoneMgr:Fire(event)
    local nextState = Transitions[self.State][event]
    if not nextState then
        -- 回调晚到、重复触发都落在这里，不用每个回调手写守卫
        LogWarn("[Zone] ZoneMgr=>Fire  当前状态不接受这个事件 event=" .. event .. " State=" .. self.State)
        return false
    end
    self.State = nextState
    return true
end
```

## 注释

- 函数上方 `---` 写**一行**说做什么，最多两行；名字已说清的（`GetName`）可不写。不写「本函数用于」、实现步骤、调用时序长文、`@brief` / `@author` / 横幅。
- 对外方法写 `---@param 名字 类型`、`---@return 类型`，只写类型不写描述；可选参数写 `name?`，在函数开头统一给默认值。私有方法和 `local function` 可省。
- 函数内默认不写注释，只写代码看不出的原因：非显然的约束或时序、绕开的坑、引擎 / UnLua 的特殊行为、看着多余其实必要的代码。
- 不写：复述代码（`-- 设置状态`）、步骤编号（`-- 1. 取配置`）、改动记录和需求编号（`-- 新增：`、`-- A2：`、`-- 原来是…`）、注释掉的旧代码。注释一多，先想是不是状态设计乱了。

```lua
-- 错：步骤编号、复述代码、函数注释写成说明书
-- 函数名：EnterZone  功能：进入区域  参数：zoneId 区域 id
function ZoneMgr:EnterZone(zoneId)
    -- 1. 获取配置
    local cfg = ZoneConfig[zoneId]
    -- 2. 设置状态
    self.State = ZoneState.Entering
end

-- 对
--- 进入区域，配置缺失时返回 false
---@param zoneId integer
---@return boolean
function ZoneMgr:EnterZone(zoneId)
```

## 模块与生命周期

- 一个文件一个类或模块，末尾 `return`；`require` 放文件顶部存成 `local`，不在函数里 `require`；变量和函数默认 `local`，不往 `_G` 加东西，不改别的模块的表。
- 注册的事件、定时器、委托、输入绑定，在对应的销毁回调（`Destruct`、`OnClose`、`Uninit`）里成对解绑；回调里用到 `self` 先用项目已有的有效性检查。
- 定时器用项目共用的；没有就在公共目录做一个（按键登记、键写成常量表、同名覆盖、整组清空、宿主销毁时自动停），不在某个系统里自己维护 `Timers` 表和 Tick。
- 热重载友好：状态放在实例或模块表上，不藏在文件级 `local` 变量里；加载文件时不注册事件、不建对象，放进 `Init`。
- 同一段逻辑出现第二次就提成函数；嵌套超过 3 层、参数超过 5 个（改传 table）就拆。文件长不是问题，职责混在一起才是。
- 同一个缩写在模块里只用一种大小写（不混 `Npc` / `NPC`）；布尔成员带项目的前缀（如 `b`）。

## 写法

- 类 / 对象方法用 `:` 定义和调用，模块函数用 `.`，不混；判空 `if not value then`，要区分 `false` 才写 `== nil`。
- 状态、类型用 `---@enum` 常量表，不写裸数字和裸字符串，引擎接口的类型码也一样，不靠注释解释数字；数值从配置取，配置缺字段在读配置的那一处校验并给默认值，用的地方不再 `or 0`。
- `..` 拼的值可能是 `nil` 时包 `tostring()`；`string.format` 的 `%s` 在 Lua 5.2+（UnLua 是 5.4）会自己转字符串，不再包 `tostring`；多个值拼接用 `string.format`，循环里拼大量字符串用 `table.concat`。
- 提前 `return` 处理异常分支；`pcall` 只包真的可能出错、出错后还要接着跑的地方，接住后 `LogError` 带上错误信息，不用 `pcall` 代替判空。
- 热路径（Tick、每帧回调、大循环）里不新建 table、闭包，不拼字符串；常用的全局函数和反复访问的 UE 属性先存 `local`（UnLua 每次访问 UE 属性都走反射）；不在 Tick 里轮询能用回调 / 事件拿到的结果；不用 `pairs` 遍历大表找东西，建索引表。

## 换行

**非必要不换行，只看结构不看字数**：条件、`return`、赋值、函数调用和参数、日志调用都写一行，不自设列宽折行。只在这几处换行：代码块（函数体、`if` / `for` 块，`end` 单独一行）；字段多或字段值是 table / 函数的多行 table（两三个简单字段照样一行）；回调参数（`function(...)` 写在调用那一行，函数体分行，`end)` 收尾）；`[[ ]]` 多行字符串；项目格式化配置（`.stylua.toml`、`.editorconfig`）规定了列宽。条件复杂到一行看不懂时提成命名清楚的局部变量，不拆续行。改旧代码时原来折了行的不顺手合并。

```lua
-- 错：日志、条件被按字数折到下一行
_SP.Logger.LogWarn(
    "[HomeDecoration] HomeDecorationScenarioDispatcher=>SwitchOutProtagonist  找不到角色管理器")
return CurrentState == ZoneState.Entering or CurrentState == ZoneState.Inside
    or CurrentState == ZoneState.Leaving

-- 对：整条一行；回调只把函数体分行
_SP.Logger.LogWarn("[HomeDecoration] HomeDecorationScenarioDispatcher=>SwitchOutProtagonist  找不到角色管理器")
return CurrentState == ZoneState.Entering or CurrentState == ZoneState.Inside or CurrentState == ZoneState.Leaving
TimerMgr:AddTimer(0.5, function()
    self:Refresh()
end)
```

## 校验与防御：不过度

先问**这个值会不会真的是 nil 或别的类型**，会才检查。

- 不检查：项目内部、来源明确的参数（私有方法、同模块互调）；刚创建 / 刚检查过的值；构造里一定赋值的成员。不写 `x = x or {}`、`if type(cb) == "function"` 这种以防万一的兜底，除非参数本来可选。
- 可判空：查找结果（`table[key]`、`FindXxx`、配置行）、可选参数、异步 / 定时器 / 事件回调里的对象、宿主传进来可能为空的对象。
- 做类型校验：外部数据（协议、存档、JSON、玩家输入、GM 命令）、调用方不受控的通用接口（入口校验一次）、本来接受多种类型的参数。
- 失败时不悄悄 `return` 吞掉：nil 正常就按正常流程走；本不该出现就 `LogError` 或 `error` / `assert`。一个值只在进入可信区域那一处查。

```lua
-- 错：内部方法，参数来源明确，却逐个做类型判断
function ZoneMgr:SetState(state, reason)
    if state == nil or type(state) ~= "number" then return end
    self.State = state
end

-- 对：直接用；只在真的可能找不到的地方判空，找不到不该发生就打错误日志
function ZoneMgr:EnterZone(zoneId)
    local cfg = ZoneConfig[zoneId]
    if not cfg then
        LogError("[Zone] ZoneMgr=>EnterZone  缺少区域配置 zoneId=" .. tostring(zoneId))
        return false
    end
    self:SetState(cfg.InitState)
    return true
end
```

## 日志

格式：`[模块英文名] 类名=>函数名  具体日志内容`（模块函数写 `模块名=>函数名`），`]` 后一个空格，函数标识和内容之间**两个**空格。

- 标签用模块英文名（去掉 `System` / `Module` / `Mgr` 后缀，项目里已有标签就沿用），不用中文；前缀全英文原样，描述写中文；描述里的代码标识（字段、参数、枚举、ID、类名、表名、路径）保留英文，带值写 `标识=值`，多个值空格隔开。
- 前缀每行手写；项目已有构造时就带好前缀的 logger 就用它，调用处只写内容。
- 先确认日志所在的类和函数，不按文件名猜；级别用已有接口（`LogError`、`LogWarn`），消息里不加级别前缀，不新增日志包装。
- 只管新写的日志；用户要求把旧的英文日志改成中文时，前缀一个字不动，只改描述。
- **只打必要路径**：失败 / 异常分支、重要状态切换、关键结果。不打函数入口的「进入 / 开始」，不给每步打开始 / 结束，成功的常规路径默认不打，Tick、循环、高频函数里不打；排查用的临时日志改完删掉。

```lua
LogWarn("[ClinkGlasses] ClinkGlassesSystem=>OnNPCStateChanged  NPC 状态不对，跳过碰杯 NPCInstanceID=" .. tostring(npcId) .. " state=" .. tostring(state))
```

## 自检

1. 每个 `self.xxx` 都在 `---@field` 里；一局的数据一处新建、一处丢掉；没有新加的布尔其实是某条流程的阶段；新职责有自己的文件。
2. 函数注释一到两行，函数内没有复述、步骤编号、改动记录、横幅、注释掉的代码。
3. `require` 在顶部、没有全局变量；事件和定时器有对应的解绑；热路径里没有新建 table / 闭包。
4. 没有过度防御；没有被拆成续行的语句；日志格式对、没有入口日志。
5. 改完用 `lua_analyze action=problems` 查这个文件的诊断（有这个工具时）。
