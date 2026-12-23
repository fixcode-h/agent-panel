// run_background 的命令和 CLI 自己跑命令过同一道授权：以前后台命令只过守卫、不问用户，
// `rm -rf Saved` 直接跑会弹卡、交给后台就不弹（2026-12-23）

/** Orchestra 里后台命令授权的那部分：每次启动 CLI 时由 server/exec/run-setup.ts 装上（要知道这次调用是哪一档权限） */
export interface OrchBackgroundGrant {
  /** 不用问、用户同意返回空串；没同意返回交给 Agent 的说明。signal：这次工具调用断开了就收掉卡片 */
  grantCommand?: (command: string, signal?: AbortSignal) => Promise<string>
}
