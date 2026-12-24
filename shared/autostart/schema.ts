/** 开机自动启动面板（ADR 0114）：外面的 Agent 要面板开着才用得上工具。实现按平台注册，见 server/autostart/ */
export interface AutostartState {
  /** 开关能不能用；不能用时 why 写原因（从源码运行、不是 Windows、找不到 AgentPanel.exe） */
  supported: boolean
  why?: string
  on: boolean
  /** 启动项指向另一份面板（搬过目录、装了两份）：页面显示路径，点开关就改成这一份 */
  other?: string
  /** 用户在任务管理器里把它禁用了：开关显示成关，并写明在哪禁用的 */
  disabledBySystem?: boolean
}
