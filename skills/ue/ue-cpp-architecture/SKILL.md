---
name: ue-cpp-architecture
description: 写或改 Unreal Engine C++ 时决定东西放进哪种类、谁拥有、怎么清理：子系统 / 组件 / 函数库 / 数据资产怎么选，UObject 怎么持有才不会被 GC 回收，委托和定时器成对解绑，默认不开 Tick；联机、存档和 GameMode 这类框架类的分工在子文件里。代码长什么样见 cpp-code-style。
user-invocable: true
compatibility: 离开 Agent 面板也能用
metadata:
  agent-panel: standalone
---

# UE C++ 结构

讲 UE C++ 的东西**放进哪种类、谁拥有、怎么清理**。项目已有的基类、模块划分、命名前缀照项目来。换行、命名、日志、导出宏见 `cpp-code-style`；模块、Build.cs 和编译见 `ue-project-structure`；引擎函数的真实签名怎么查见 `ue-cpp-engine-api`（有这个技能时）。

GameMode / GameState / PlayerState / Controller 各管什么、联机时谁有权改、怎么存档，读同目录的 `gameplay-framework.md`。

## 东西放进哪种类

| 要做的                                                               | 用                                                                                                   | 不要                                                  |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| 整个游戏 / 一个世界 / 编辑器里只有一份的服务（管理器、注册表、缓存） | `UGameInstanceSubsystem`（跨地图）/ `UWorldSubsystem` / `UEditorSubsystem` / `ULocalPlayerSubsystem` | 自写单例、静态全局变量、挂在 GameMode 上的「Manager」 |
| 跟着某个 Actor 的一块行为（交互、背包、技能槽）                      | `UActorComponent` / `USceneComponent`，挂到需要的 Actor 上                                           | 往 Character 基类里继续加函数和成员                   |
| 不带状态的工具函数、给蓝图用的入口                                   | `UBlueprintFunctionLibrary` 或命名空间里的自由函数                                                   | 塞进某个业务类当静态函数                              |
| 一类会继续加的条目（技能、物品、关卡规则）                           | 数据（`UPrimaryDataAsset` / `UDataTable`）+ 少量策略类，按键注册                                     | 一个大 `switch (Type)`                                |
| 策划要调的数值                                                       | `UPROPERTY(EditDefaultsOnly)`、`UDeveloperSettings`、DataAsset / DataTable                           | 写死在 `.cpp` 或 Lua 里                               |
| 资产路径                                                             | 软引用（`TSoftObjectPtr` / `TSoftClassPtr`），集中在一处配置，异步加载                               | 代码里散落 `/Game/...` 字符串，构造函数里硬引用大资源 |

- 继承超过两层、子类只为改一两个行为时，改成组件或策略对象。
- 一个类一对 `.h` / `.cpp`，`.h` 只放接口，实现细节和只在本文件用的东西放 `.cpp`。一个类加了新职责，拆成组件、子系统或辅助类，原类只留调用。
- 跨插件、可单独开关的能力做成独立模块。

## 生命周期和 GC

- `UObject` 成员指针一律加 `UPROPERTY()`，类型用 `TObjectPtr`（UE5）；只写 `TObjectPtr`、不加 `UPROPERTY()`，照样会被 GC 回收。不拥有的用 `TWeakObjectPtr`，用之前 `IsValid()`。
- 非 `UObject` 的类要持有 `UObject` 时实现 `FGCObject::AddReferencedObjects`，或改成弱指针。
- 成对：`Initialize` / `Deinitialize`、`BeginPlay` / `EndPlay`、委托 `AddUObject` / `RemoveAll(this)`、`SetTimer` / `ClearTimer`（或 `ClearAllTimersForObject`）。谁绑定谁解绑。
- 异步回调（Latent、加载完成、网络返回、定时器）里先判宿主还有效、会话还是发起时那一个，再往下做；Lambda 不捕获 `UObject` 裸指针。后台线程里不碰 `UObject`，回到游戏线程再用。
- 构造函数在 CDO 上也会执行：要世界、游戏实例的事放进 `BeginPlay` / `Initialize`。
- 运行时可恢复的情况（资源没找到、配置缺字段）返回失败并记日志；`check` 只用于程序员错误，**不能让一次错输入弄崩编辑器**。

## Tick

- 默认 `PrimaryActorTick.bCanEverTick = false`，用事件、委托、定时器驱动；必须 Tick 的写清为什么，并降频（`TickInterval`）。
- 不在 Tick 里 `GetAllActorsOfClass`、查找组件、分配内存、拼字符串。

## 状态、注册表、引擎版本

- 流程阶段用一个 `UENUM` 字段 + 集中在一个函数里的转移表，非法转移记 `Warning` 后忽略；一局的数据放进一个 `USTRUCT`，开始时新建、结束时整体重置一次（为什么这样做见 `coding-standards` 第二节）。
- 注册表在模块 `StartupModule` 里注册、`ShutdownModule` 里反注册，重复注册报错；调用方按键查表。
- 同一份代码要支持几个引擎版本时，差异只写在 `<插件>Compat.h`（`ENGINE_MAJOR_VERSION` / `UE_VERSION_NEWER_THAN`），业务代码不直接判断版本。
- 改存盘格式、配置结构、网络协议时带版本号和迁移。

## 自检

- [ ] 新加的东西放对了类：服务进子系统、Actor 行为进组件、工具进函数库？
- [ ] 新的 `UObject*` 成员有 `UPROPERTY` 或是弱指针？委托、定时器有对应的解绑？
- [ ] 新加的 `bool` 成员是不是某条流程的阶段？新开的 Tick 必要吗？
