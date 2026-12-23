---
paths: server/vcs/**, server/hooks/p4-open.ts, server/p4-split.ts, server/p4-review-diff.ts, server/cherry-pick.ts, server/exec/vcs-history.ts, server/exec/vcs-run.ts, server/file-index/vcs.ts
---

# 版本管理（P4 / SVN）

## P4 的假应答用录下来的，新加的 p4 用法先在真 p4d 上跑一遍

- 规则：单测里要 p4 的回话时用 `p4Reply`（`server/vcs/fixtures/p4-replies.ts`），没有的加进 `record-p4.ts` 再录，不照印象手写；新写一条 p4 命令，或者改了怎么认它的输出，在 `server/vcs/real-p4.test.ts` 里加一条真跑的。判断「没办成」看三样：退出码、stdout、stderr——p4 常常退出码 0、什么都不说。
- 起因：手写的假应答写错了几处（层级、退出码、写在哪个流），单测一直是绿的；817ad197a 用真 p4d 一核对就查出六个用户能碰到的毛病（文件索引一直是空的、历史版本当成空文件……）。
- 防线：`npm run test:p4`、CI 的「真 P4 测试」（`.github/workflows/real-p4.yml`）；`server/vcs/fake-p4.test.ts` 拿假 p4 和真的逐字对照。
