// 对话里 Agent 启动工作流前先问用户（用户 2026-12-02）：工作流一跑就是一串节点、开分支改代码，
// 用户同意了才起；卡上能选「本对话不再询问」，之后这个对话里再启动工作流都不问（授权类型 workflow，shared/grants/kinds.ts）

type Receipt = { ok: boolean; info: string }

/** 要启动的那次运行：卡片上给用户看 */
export interface WorkflowGrantInfo {
  /** 工作流 id 和名字 */
  workflowId: string
  workflow: string
  /** 运行标题、要做的事 */
  title: string
  input: string
}

/** Orchestra 里请用户同意启动工作流的那部分：没有时（在线演示、子任务）直接启动 */
export interface OrchWorkflowGrant {
  grantWorkflow?: (info: WorkflowGrantInfo) => Promise<Receipt>
}

/** EngineHost 里的那部分：弹卡、等用户点、记下「本对话不再询问」（server/grants/workflow.ts） */
export interface WorkflowGrantHost {
  grantWorkflow?: (info: WorkflowGrantInfo) => Promise<Receipt>
}
