// EngineHost 里「在工具里等后台命令」的那部分（shared/jobs/inline-wait.ts，ADR 0067 第 5 节、ADR 0103）。
// 单独成一个小接口，不往 BuildHost 上加成员（重构文档第 5 条）

/** 等待为什么提前结束（没有就是全部等到了） */
export type InlineStop =
  /** 到上限了还没跑完 */
  | { why: 'cap' }
  /** 面板的提醒（很久没输出、跑得比预期久）：note 是提醒正文 */
  | { why: 'notice'; note: string }
  /** 用户或别的对话有新消息要这个对话先处理 */
  | { why: 'message' }

export interface InlineWaitResult {
  /** 等到了的那几条（编号 + 推回时要说的那段话） */
  done: { id: string; text: string }[]
  stop?: InlineStop
  /** 没点名编号（ids 为空）时实际等的那几条：这个对话正在跑、在排队的后台命令，不含常驻服务 */
  ids?: string[]
}

export interface InlineJobsHost {
  /**
   * 在工具里等这几条后台命令（ids 为空等这个对话全部没结束的）：期间跑完的结果直接交回、不再推信；
   * 没跑完的（到上限、被提醒或新消息打断）照常在跑完时推回，或者再等一次。
   * liveOnly：只等其中还没结束的（事后来等的 check_background 用；刚交出去的命令不用，它的结果还在路上）
   */
  awaitJobs?: (ids: string[], ms: number, signal?: AbortSignal, liveOnly?: boolean) => Promise<InlineWaitResult>
}

/** 调用方要在工具里等多久：ms 为 0 是不等（交出去马上返回），signal 是 CLI 断开的信号 */
export interface JobWait {
  ms: number
  signal?: AbortSignal
}

/** Orchestra 里等后台命令的那部分 */
export interface OrchJobWait {
  /**
   * 等后台命令出结果（check_background 查正在跑的命令时转成等待）：id 不写等这个对话全部没结束的（不含常驻服务）。
   * 返回等到的结果和没等到时的下一步；没有可等的返回空
   */
  waitJobs(id: string, wait: JobWait): Promise<string>
}
