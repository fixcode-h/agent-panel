// 父对话模式（shared/parent-modes）在引擎里要用的宿主能力：全能对话开子对话的分配门禁、子对话收尾要不要评审。
// 单独成一个小接口，不往 OverrideHost / VcsHost 上加成员（重构文档第 5 条）

export interface ParentModeHost {
  /**
   * 面板自己的门禁拦下时调（server/hooks/overrides.ts 的 gateDeny）：用户放行过就返回空串，否则记下拦了什么、返回原因加放行提示。
   * 引擎里的门禁（全能对话开子对话要用户分配）也走它，放行卡和钩子的是同一套
   */
  gateDeny?: (gate: string, name: string, target: string, reason: string) => string
  /** 子对话收尾前要不要评审（按父对话的角色，server/tasks/children/review-policy.ts）；不给按要评审算 */
  childReview?: boolean
}
