/**
 * 页面事件流上的「这份数据变了」通知（重构设计 2026-12-18 第六期，去轮询）：
 * 服务端只说哪一类数据变了（和变的是哪几个），页面里用到它的地方重新取一次，不带数据本身。
 * 数据小、每次都整份推更省事的（后台作业、文件索引状态）照旧各自推整份，不走这里。
 *
 * 加一类：在这里登记名字，服务端在数据写完的地方调 server/page-events.ts 的 resourceChanged，
 * 页面用 web/src/lib/api/use-resource.ts 的 `changed` 选项或 onResourceChanged 订阅。
 */
export const CHANGED_RESOURCES = {
  /** 全局设置存了新的（设置页、对话里的 AI、切换账号、装好的 CLI 换了路径、导入数据……） */
  settings: '全局设置',
  /** 定时计划（config/schedules.json）有写入：到点启动、错过、检查了触发条件、用户改了 */
  schedules: '定时计划',
  /** 父对话名下的工作流运行变了；keys 是父对话 id */
  'flow-runs': '名下的工作流运行',
  /** 用户报的 Bug（多半是子对话）变了：总览页 Bug 视图 */
  bugs: 'Bug 列表',
  /** 父对话名下的子对话列表变了（状态、进程、后台命令、独立分支的 git 结果）；keys 是父对话 id */
  children: '子对话列表',
  /** 「挂载到 Agent」页的整份状态变了（重新生成了挂载目录、插件或 MCP 库变了、启动检查更新了指向）：挂载页和 MCP 页的「外面也用」重取 */
  mounts: '挂载到 Agent',
  /** 走供应商花的钱跨过了提醒线、到了全局上限，或者调了上限后又落回来（server/usage/ledger.ts）；平时每一笔不通知 */
  spend: '全局花费上限',
  /** 「从以前的对话里找」有进展：开始了、找完了、记下了几条（server/knowledge/history）；keys 是项目 id */
  'knowledge-history': '从以前的对话里找到的',
} as const
export type ChangedResource = keyof typeof CHANGED_RESOURCES

export interface ChangedSignal {
  type: 'changed'
  what: ChangedResource
  /** 变的是哪几个（各类自己定含义）；不给表示整类都要重取 */
  keys?: string[]
}

/** 这条通知和我有没有关系：类别对得上，并且没限定 key、或者我关心的 key 在里面 */
export function changedHits(s: ChangedSignal, what: ChangedResource, key?: string) {
  if (s.what !== what) return false
  return !s.keys || !key || s.keys.includes(key)
}
