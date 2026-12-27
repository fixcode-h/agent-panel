# 「程序走代理」本该转进代理的流量被拦掉，页面也一直在说断网

- 状态：已修复（云端真内核和界面检查、GitHub 的 Windows 机器真装真跑都过；重启电脑、真实机场和静态 IP 等用户本机确认）
- 症状：选中的程序在面板关着、刚重启电脑、用 UDP、增删名单时上不了网，页面写的也是「不能联网」「拦下」
- 入口：`server/tools/app-proxy/kernel-service.ts`、`server/tools/app-proxy/capture/`、`shared/tools/app-proxy/udp.ts`、`web/src/components/tools/app-proxy/`
- 根因类型：把兜底当成了重点，能转的流量没有去转
- 模块：`web`
- 关键词：程序走代理、断网、拦截、UDP、面板关着、重启电脑、系统代理、app-proxy

## 现象

用户 2026-12-27：「不是拦截程序的网络，不让其走出去，而是全部改成走代理走出去」。

## 根因

一期照「代理不通就断网」设计，几种情况代理明明能用，流量却被拦了：

1. 代理内核由面板起，面板一关、电脑重启后还没开面板，名单里的程序就断网。
2. UDP 不管线路转不转都拦。
3. 一有变化就重启接管组件：程序自动更新、别的代理软件开关，名单里的程序都断几秒。

页面、安装说明、提示也都在讲怎么拦。

## 修复

- 内核交给系统服务 `AgentPanelProxyKernel` 跑，跟着 Windows 启动；面板只交配置、拨开关、看状态，关掉重开都不断线。
- 每条线路自动测转不转 UDP，程序上能打开「UDP 也走代理」；没开或转不了的，程序改用 TCP 照样走代理。默认不开：发完很快就关端口的 UDP 接管组件认不出来，会直接连出去（ADR 0111）。
- 名单实际没变时不重启接管组件，只改防火墙规则。
- 系统代理指着别的代理软件时，照着它连的程序走不到这里的线路：页面提醒，给「打开 Windows 代理设置」。
- 说法全部改成讲「走代理」。

## 防线

`scripts/app-proxy/check-kernel.mjs --service`、`scripts/app-proxy/check-windows.mjs`、`scripts/ui/17-app-proxy.mjs`、`17b-app-proxy-manage.mjs`；通用规则在 `docs/lessons/tools.md`。
