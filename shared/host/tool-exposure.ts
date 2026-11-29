// Orchestra 里决定「哪些面板工具先不列、收进 more_tools」的那部分。
// 单独成一个小接口，不往 Orchestra 大接口上加成员（重构文档第 5 条）

export interface OrchToolExposure {
  /** 按父对话模式额外收进 more_tools 的面板工具（shared/parent-modes 的 deferTools） */
  deferTools?: readonly string[]
}
