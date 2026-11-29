// EngineHost 里「在工具里先等后台命令一会儿」的那部分（shared/jobs/inline-wait.ts，ADR 0067 第 5 节）。
// 单独成一个小接口，不往 BuildHost 上加成员（重构文档第 5 条）

export interface InlineJobsHost {
  /**
   * 在工具里先等这几条后台命令一会儿：期间跑完的结果直接交回、不再推信，
   * 返回跑完了的那几条（编号 + 推回时要说的那段话）；没跑完的照常在跑完时推回
   */
  awaitJobs?: (ids: string[], ms: number) => Promise<{ id: string; text: string }[]>
}
