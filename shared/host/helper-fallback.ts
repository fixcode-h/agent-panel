/** 派出去的子任务失败时换备用供应商（设计稿 4 期，server/tasks/quota-resume.ts） */
export interface HelperFallbackHost {
  /**
   * 子任务失败、原因已经写进对话以后调：供应商那边的问题（额度、限流、连不上）记一条临时改道，不替它重跑。
   * 返回附在失败原因后面、交给派它的 Agent 看的一句：不说的话它以为重派还是会断在同一家上，就自己做了。没换是空串
   */
  helperFailed?: (stepId: string) => Promise<string>
}
