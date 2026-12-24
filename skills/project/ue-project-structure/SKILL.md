---
name: ue-project-structure
description: 在 UE 工程或 UE 插件源码里（有 .uproject、.uplugin 或 *.Build.cs）搜代码、加模块或依赖、编译和验证、搬动资产、准备 Cook 之前使用：搜索要排除哪些目录、Build.cs 依赖怎么写、验证到编译通过为止、改反射和资产会伤到哪些已有数据。C++ 写法见 cpp-code-style，东西放进哪种类见 ue-cpp-architecture。
user-invocable: true
compatibility: 离开 Agent 面板也能用
metadata:
  agent-panel: standalone
---

# UE 工程

第一次碰一个工程或模块，**先找文档，再进最小的目录**：先看 `AGENTS.md`、项目文档里的 `MODULE-MAP.md` 和模块 README（P4 / SVN 工程的文档常在项目外同级的 `ProjectDoc/docs/`），里面常常写了功能在哪个目录；没有才从 `.uproject` / `.uplugin` 的模块列表定位到 `Source/<模块>/`。要新建模块也一样，先搭能编过的最小目录，再往里加。

## 搜代码

- 不在工程根目录全仓搜：几十万个文件，会把编译产物一起扫出来，跑好几分钟。已知文件直接读，要搜就限定到 `Source/<模块>/` 或 `Plugins/<插件>/Source/`，没命中再往外扩一级。
- 一定排除 `Binaries/`、`Intermediate/`（`*.generated.h` 在这里）、`Saved/`、`DerivedDataCache/`、`Build/`、`.vs/`，插件里的同名目录也一样。`grep -r`、`findstr /s` 不会跳过这些目录，用 `rg`。
- `.uasset` / `.umap` 是二进制，只按文件名找，不搜内容。要查资产被谁引用，用编辑器的 Reference Viewer；要查哪些蓝图用了某个 C++ 类，接着 UEToVS 时用它的 `find_blueprint_usages`。

```bash
rg -n -g '!Binaries' -g '!Intermediate' 'FMyClass' Source/MyGame/
rg --files Content -g '*.uasset' -g '*.umap' | rg 'BP_Player'
```

## 模块和依赖

- 依赖只能从上层指向底层，公共能力抽到底层模块。Runtime 模块不依赖编辑器模块，否则编辑器里能跑、打包时失败。
- `Build.cs`：公开头文件里 include 了谁，谁放 `PublicDependencyModuleNames`；只在 `.cpp` 里用的放 `Private`。`Public/` 的头文件不 include `Private/` 的，本模块能编，别的模块会失败。
- 导出宏默认不加，放在 `Public/` 下也一样，细则见 `cpp-code-style` 的 `details.md`。
- 新增模块几处一起改：`<模块>.Build.cs`、`.uproject`（或 `.uplugin`）的 `Modules`；游戏工程自己的模块还有 `Target.cs` 的 `ExtraModuleNames`，插件里的模块不用。

## 编译和验证

- **验证到编译通过为止**：不自己跑引擎自动化测试（`-ExecCmds="Automation RunTests …"`、Gauntlet），用户明确要求时才跑。GameTest 脚本也一样，用户明确要求才写、才跑，没要求不跑也不问。
- 要开编辑器、PIE、真机才看得到的结果，写成「延期验证」，写明步骤。只在编辑器里看过的，不说打包后也没问题。
- 用项目自己的编译脚本或引擎的 `Build.bat`，带 `-WaitMutex`。同一时间只编一个，中间产物会互相覆盖。
- 编不过先看第一条错误，后面的多半是连带的；UHT 的错误指到反射声明那一行。
- 改了反射结构（加减 `UPROPERTY` / `UFUNCTION`、改类型、改枚举）不能靠 Live Coding，要关掉编辑器完整编译再打开。

## 反射、资产和配置

- 删 `UPROPERTY` 字段会让已有资产丢掉这份数据，改枚举项会让已有资产读错：动手前想好旧资产怎么读。
- 资产改名、移动只在编辑器里做（会留重定向器），不直接动文件。命名跟项目已有的前缀（`BP_`、`WBP_`、`DA_`、`DT_`……）。
- 改 `Config/*.ini` 前确认哪一级生效：引擎的 Base、项目的 Default、本机的 `Saved/`。
- Cook 只打进被引用到的资产，运行时按路径加载的要写进 `DefaultGame.ini` 的 `DirectoriesToAlwaysCook`。Cook 失败先查引用丢失、Runtime 模块用了编辑器模块、插件没启用。
