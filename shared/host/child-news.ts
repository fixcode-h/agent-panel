/**
 * 父对话手上的子对话阶段新不新（报告 B6）：面板记着这个父对话上次看到的每个子对话走到哪（shared/children/stage.ts），
 * 有变化时在它下一次调用面板工具的结果后面补一句、向用户发问之前先告诉它。
 */
export interface ChildNewsHost {
  /**
   * 父对话还不知道的子对话阶段变化（一个子对话一行），取过就算知道了；没有变化是空串。
   * decidedOnly：只要用户拍板过的变化（确认、退回了报告），提问前用它判断问题是不是过时了
   */
  childNews?: (decidedOnly?: boolean) => Promise<string>
}

export interface OrchChildNews {
  /** 只有父对话自己有：派出去的子任务不管子对话 */
  childNews?: () => Promise<string>
}
