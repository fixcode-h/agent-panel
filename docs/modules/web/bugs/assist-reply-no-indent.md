# 「AI 优化」弹窗生成中的内容贴着左边，前面没有留白

- 状态：已修复
- 症状：「用 AI 优化…」弹窗生成中，思考过程、说明、工具行都贴着弹窗左边，前面没有空隙，和普通对话不一样；写完那一下又整段往右跳一格
- 入口：`web/src/components/assist/AssistDialog.tsx` 的左栏对话，回复在 `web/src/components/assist/AssistReply.tsx`
- 根因类型：同一种内容两处各画一份，少套了共用外框
- 模块：`web`（`web/src/components/assist/`），配套 `scripts/ui/03b-assist-reply.mjs`
- 关键词：AI 优化、AI 初始化项目、AssistDialog、AssistReply、ChatReply、FoldedRun、reply-body、缩进、留白、贴左、对齐、吸顶漏缝

## 现象

用户 2026-12-26 截图「用 AI 优化「AI 初始化项目」」弹窗生成中的样子，圈出左边一列：「这前面不应该有空隙么」。头像图标、思考图标、工具行、正文都从弹窗内边距处开始，没有普通对话里「图标在最左、内容缩进到名字那一列」的层次。

## 根因

- 缩进来自 `ChatReply` 外层的 `.reply-body`（`web/src/index.css`，左缩进 32px，回复头再退回最左）。弹窗里写完的一轮用的是 `ChatReply`，生成中的 `JobProgress` 却直接画 `<FoldedRun … live author>`，没有这层外框。
- 实测生成中正文、工具行左边在 187，写完变成 219，正好差这 32px。
- 滚动区自己带上内边距（`py-4`），`sticky top-0` 的回复头吸住时上方漏出 16px 滚过去的内容。

## 修复

- 新文件 `AssistReply.tsx`：`LiveReply`（生成中）和 `TurnReply`（写完）都套 `ChatReply`，进度、「格式校验通过」、报错作为它的 `children`，都落在名字那一列。
- 生成中插话时，被插话切开的前一段还没有输出就不画，免得留一个只有名字的空回复头。
- 滚动区的内边距挪到里面一层，回复头贴住顶边；`--frost-bg` 按弹窗底色。

## 防线

- `scripts/ui/03b-assist-reply.mjs`：假 CLI 按录像吐一轮，生成中和写完分别量思考、正文、工具行、进度 / 结果的左边是不是和名字对齐，正文写完前后位置不变，并用 `stickyLeakProblems` 查回复头上方漏缝。改前的构建跑它会失败。
