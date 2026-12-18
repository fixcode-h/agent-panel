<!-- 由 shared/builtin/bug-method.ts 生成（node scripts/gen-debug-skill.mjs），不要手改：改方法只改那个文件，再重新生成 -->

- 用户报的、要查原因的 Bug（父对话派单写了 kind: "bug"、你有 submit_diagnosis 工具，或用户发了 /bug）走完整流程：先读同目录的 `panel/full-flow.md`，按里面八个阶段做。正文「走哪条路」里给用户报的 Bug 的那一行不适用。
- 只读的排查分析（分析角色）：做 `panel/full-flow.md` 的前五个阶段，改代码的部分写成建议。
- `panel/full-flow.md` 的内容：级别、立案、定位、时间线、归因含版本归因、修复设计、分阶段交报告、修复验证、防复发、排查记录、排查报告的小节。走简易版时不用读。
- `calltree` 代码块面板会画成树。
