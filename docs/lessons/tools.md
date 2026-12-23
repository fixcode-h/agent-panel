---
paths: server/tools/**, shared/tools/**
---

# 小工具（server/tools/）

## 配置、推送、下载走共用的函数，不各写一份

- 规则：工具自己的配置文件用 `server/tools/config-file.ts`（坏文件留档、读改写排队），推整份状态用 `server/tools/overview-push.ts`（同一时间只算一份、不发旧的），下程序包用 `server/update/fetch-binary.ts`（核对 SHA256、几处同时要只下一次、能取消），分几步做的长任务用 `server/tools/step-job.ts`（步骤、取消、登记成后台作业）。
- 起因：三个工具各抄一份，漏的地方各不相同：frp、程序走代理的配置坏了悄悄当空的、下次保存盖掉原文件，frp 先算的状态后到、把新的盖掉（e9b920be8、94cd1a0a8、ca239084e 收成一份）。
- 规则：「坏过、还没处理」这类状态不能只记在内存里：坏文件挪走以后，重启面板读到的是「没有文件」，和第一次打开一样，提示没了、按它挡着的事（不把空名单交给接管组件）也放开了。从留档认（`server/store.ts` 的 `lastBroken`）。
- 防线：`config-file.test.ts`、`overview-push.test.ts`、`fetch-binary.test.ts`。

## 在别人机器上做事：有时限、能取消、做完要查结果

- 规则：连服务器、起外部程序的每一步都要有时限并接住取消的 signal，作业才放得开；服务起停不能只看命令的退出码，等一下再查它是不是真的在跑；密码只交给确实会读它的程序（免密 sudo 不读标准输入，密码会被后面的 shell 当成命令执行），进报错和日志前先遮掉。
- 起因：frp 部署断网后作业一直占着只能重启面板，重启 frps 失败还弹「已重启」，SSH 密码被当成命令执行并写进日志（394bee218、bab8e50fb、4bc182648）。
- 规则：给连接加「多久没回应就断开」时，想清楚问话排在哪：ssh2 的问话和要传的数据走同一条路，一次排进去 2 MB，上行慢时问话半分多钟才轮得到，正在传的反而被断开；要么限制排队的量，要么有进展就重新计时。
- 规则：取消的 signal 要交给负责重试的那一层（`fetchPackage`、`downloadFile` 的 `signal`），只掐断它发出去的请求不算：它当成断线，隔几秒重试几次、再换下一个来源。测取消时假服务要像 GitHub 一样按 Range 分片给，不支持 Range 的走的是另一条路，测不出来。
- 起因：GitHub 加速下载点了取消要三四秒才停，日志里还写「换了下一个来源」（1556f3f3f）。
- 防线：`server/tools/frp/ssh.test.ts`、`frps-status.test.ts`、`deploy.test.ts`、`server/tools/gh-download.test.ts`，界面检查 `14b-frp-server`。
