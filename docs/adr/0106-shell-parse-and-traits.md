# ADR 0106：命令切段只有一份，程序的性质登记在特征注册表

状态：已接受（用户 2026-12-18 定「按推荐的来」） · 2026-12-18

- 影响范围：`shared/shell/`（新）、`shared/allow-rules.ts`、`shared/hooks/defs.ts`（`commandSegments`）、`shared/command-scope.ts`、`server/exec/redirect.ts`、`server/grants/auto.ts`、`server/hooks/guards*.ts`、`shared/knowledge/capture.ts`、`shared/custom-tools/match.ts`、`server/exec/rpc/claude.ts`。
- 关系：接着 ADR 0105（授权入口）、ADR 0084（搜索改道，`splitTop` 原来在 tool-gateway 目录下的 shell-split 文件里，这次搬过来）。模块说明见 `docs/modules/shell/README.md`。
- 设计稿：「授权体系优化与重构设计」（2026-12-18）第 4.2 节，对应问题 A7、B2、B3。

## 背景

切段写了好几处，除了搜索改道那一份都是不看引号的正则：`rg "A|B"` 在引号里被切开，后半段认不出是什么，于是这条只读命令也要弹卡；`git commit -m "a; b"` 拿不到「本对话不再询问」。解释器名单两份、互相不一样；删除命令的名单文档守卫里有 `Remove-Item`，放行规则里没有，`Remove-Item` 能被「本对话不再询问」记住。放行规则对解释器只记程序名，放行一次 `node a.js` 等于放行所有 `node …`；MCP 工具只记工具名，放行 `list` 等于放行 `delete`。

## 决策

1. **切段、取词、取程序名只在 `shared/shell/parse.ts`**。`splitTop` 是严格的（认不准返回 undefined），`shellParts` 是宽松的（认不准退回按符号切）。
2. **判断「能不能放行」的用严格切法，认不准就不放行；拦危险操作的守卫两种切法的段都看**（`wide`）。只按引号切的话，`find -exec sh -c "…; rm -rf ~"` 这类藏在引号里的命令守卫就看不到了，切换时把测试和样本里 617 条命令按新旧切法逐条比过：59 条不同，全是「引号里的分隔符不再切」，对守卫来说只有这一类会变松。
3. **程序的性质登记在 `shared/shell/traits/`**，用的地方只问 `hasTrait`。只读要看子命令和参数，单独放 `read-only.ts`。
4. **解释器的放行规则按「程序 + 脚本路径」记**，`-e` / `-c` 直接带代码的不给规则；`python -m 模块` 按模块记。
5. **用 `action` 分动作的工具，放行规则带上动作**（`tool:<工具名>:<action>`）。

## 没选的做法

- 引一个完整的 shell 解析库：要处理 bash、cmd、PowerShell 三种写法，库只管 bash；现在的用途只需要切段和认程序名。
- 守卫也只用严格切法：更干净，但会漏掉引号里转手执行的命令。
- 给旧的 `command:node` 规则写迁移：没法知道当时放行的是哪个脚本，留着不起作用、下次重新问更稳妥。

## 后果

- 带引号的只读命令（`rg "A|B" src | head`）不再弹卡，带引号的提交说明能拿到「本对话不再询问」。
- `Remove-Item`、`erase`、`nohup`、`watch` 这类不再能被记住。
- 之前勾过「本对话不再询问」的 `node` / `python` 命令会再问一次（按脚本）；MCP 工具带 `action` 的也会按动作再问一次。
- `shared/knowledge/distill.ts` 生成的独立钩子脚本里还有一份正则切法，它在面板外跑，引不了模块。
