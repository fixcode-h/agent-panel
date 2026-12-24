---
name: ue-cpp-architecture
description: 写或改 Unreal Engine C++ 时的结构规则：全局服务用子系统（GameInstance / World / Editor / LocalPlayer Subsystem）不用单例，跟着 Actor 的行为做成组件、组合优于继承，无状态工具放函数库，一个类一对 .h/.cpp、头文件只放接口、前向声明代替 include；UObject 指针用 UPROPERTY / TObjectPtr / TWeakObjectPtr 守住 GC，委托和定时器成对解绑，异步回调先判有效；默认关 Tick、用事件和定时器；配置放 UDeveloperSettings、策划数据放 DataAsset / DataTable，注册表在模块启动时注册；版本差异只写在 Compat 头；流程状态用 UENUM + 转移表。格式见 cpp-code-style，查引擎 API 见 ue-cpp-engine-api。
user-invocable: true
compatibility: 离开 Agent 面板也能用
metadata:
  agent-panel: standalone
---

# UE C++ 结构

讲 UE C++ 的东西**放进哪种类、文件怎么分、生命周期怎么守**。换行、命名、日志格式见 `cpp-code-style`；模块、Build.cs、UHT 和编译见 `ue-project-structure`；查引擎函数的真实签名见 `ue-cpp-engine-api`（装了 UE 插件时有）。项目已有的基类、模块划分、命名前缀照项目来。

## 东西放进哪种类

| 要做的                                                               | 用                                                                                          | 不要                                                  |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| 整个游戏 / 一个世界 / 编辑器里只有一份的服务（管理器、注册表、缓存） | `UGameInstanceSubsystem` / `UWorldSubsystem` / `UEditorSubsystem` / `ULocalPlayerSubsystem` | 自写单例、静态全局变量、挂在 GameMode 上的「Manager」 |
| 跟着某个 Actor 的一块行为（交互、背包、技能槽）                      | `UActorComponent` / `USceneComponent`，挂到需要的 Actor 上                                  | 往 Character 基类里继续加函数和成员                   |
| 不带状态的工具函数、给蓝图用的入口                                   | `UBlueprintFunctionLibrary` 或命名空间里的自由函数                                          | 塞进某个业务类当静态函数                              |
| 一类可扩展的条目（技能、物品、关卡规则）                             | 数据（`UPrimaryDataAsset` / `UDataTable`）+ 少量策略类，按键注册                            | 一个大 `switch (Type)`                                |
| 可调的参数                                                           | `UDeveloperSettings`（项目设置里能改）、DataAsset                                           | 写死在 `.cpp` 里的常量                                |

GameMode / GameState / PlayerState / Controller 这些 Gameplay 框架类各管什么、联机时谁有权威，见 `ue-project-structure` 的 `gameplay-framework.md`。

组合优于继承：继承层级超过两三层、子类只为改一两个行为时，改成组件或策略对象。

## 文件

- 一个类一对 `.h` / `.cpp`，文件名和类名对应（去掉 `U` / `A` / `F` 前缀）。一个文件里不放几个不相干的类。
- `.h` 只放接口：公开函数、必须给反射看的 `UPROPERTY` / `UFUNCTION`、少量内联；能前向声明的不 include。实现细节、只在本文件用的辅助函数和常量放 `.cpp` 的匿名命名空间。
- 一个类加了新职责（一组新的函数和成员服务于同一件新事情），把它拆成组件、子系统或辅助类，原类只留调用。
- 跨插件、可单独开关的能力做成独立模块，`Build.cs` 写清依赖方向，底层模块不依赖上层。

## 生命周期和 GC

- `UObject` 成员指针一律加 `UPROPERTY()`，类型用 `TObjectPtr`（UE5）；只写 `TObjectPtr`、不加 `UPROPERTY()`，照样会被 GC 回收。不拥有的用 `TWeakObjectPtr`，用之前 `IsValid()`。
- 非 `UObject` 的类要持有 `UObject` 时实现 `FGCObject::AddReferencedObjects`，或改成弱指针。
- 成对：`Initialize` / `Deinitialize`、`BeginPlay` / `EndPlay`、委托 `AddUObject` / `RemoveAll(this)`、`SetTimer` / `ClearTimer`（或 `ClearAllTimersForObject`）。谁绑定谁解绑。
- 异步回调（Latent、加载完成、网络返回、定时器）里先判宿主还有效、会话还是发起时那一个，再往下做。
- 运行时可恢复的情况（资源没找到、配置缺字段）返回失败并记日志；`check` 只用于程序员错误，不能让一次错输入弄崩编辑器。

## Tick 和性能

- 默认 `PrimaryActorTick.bCanEverTick = false`，用事件、委托、定时器驱动；必须 Tick 的写清为什么，并降频（`TickInterval`）。
- 不在 Tick 里 `GetAllActorsOfClass`、查找组件、分配内存、拼字符串；缓存引用。
- 大资源用 `TSoftObjectPtr` / `TSoftClassPtr` 异步加载，不在构造函数里硬引用。

## 状态

- 一条流程的阶段用一个 `UENUM` 字段 + 转移表（`TMap<EState, TMap<EEvent, EState>>` 或一个 `switch` 集中在一个函数里），不用几个 `bool` 组合；非法转移记 `Warning` 后忽略。
- 一次会话 / 一局的数据放进一个 `USTRUCT`（或 `UObject`），开始时新建、结束时重置成默认值一次，不在多处逐个字段清零。

## 扩展和版本

- 注册表：模块 `StartupModule` 里注册、`ShutdownModule` 里反注册，重复注册报错；调用方按键查表。
- 同一份代码要支持几个引擎版本时，差异只写在 `<插件>Compat.h`（`ENGINE_MAJOR_VERSION` / `UE_VERSION_NEWER_THAN`），业务代码不直接判断版本。
- 改存盘格式、配置结构、网络协议时带版本号和迁移。

## 自检

- [ ] 新加的东西放对了类：服务进子系统、Actor 行为进组件、工具进函数库？
- [ ] `.h` 里有没有多余的 include 和实现细节？
- [ ] 新的 `UObject*` 成员有 `UPROPERTY` 或是弱指针？委托、定时器有对应的解绑？
- [ ] 新加的 `bool` 成员是不是某条流程的阶段？
- [ ] 新开的 Tick 必要吗？
