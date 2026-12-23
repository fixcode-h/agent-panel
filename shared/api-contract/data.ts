/**
 * 设置「数据」和「清理」的接口契约（写法见 ./define.ts；服务端 server/data.ts、server/cleanup.ts）。
 * 结构本身（占用、内存采样、清理清单）在 shared/data.ts
 */
import { z } from 'zod'
import {
  BUILD_OUTPUTS,
  CLEARABLE_KINDS,
  CleanupReport,
  DataUsage,
  DataVersionState,
  ImportRecord,
  MemoryUsage,
  WorktreeCleanup,
  type BuildOutputId,
} from '../data.ts'
import { endpoint } from './define.ts'

const Revealed = z.object({ ok: z.boolean(), dir: z.string() })
const Cleared = z.object({ ok: z.boolean(), bytes: z.number() })
const BUILD_IDS = BUILD_OUTPUTS.map((b) => b.id) as [BuildOutputId, ...BuildOutputId[]]

export const dataContract = {
  usage: endpoint({ method: 'GET', path: '/data', res: DataUsage }),
  /** 只取内存采样（最新一个 + 序列 + 面板规模），不遍历数据目录 */
  memory: endpoint({ method: 'GET', path: '/data/memory', res: MemoryUsage }),
  reveal: endpoint({ method: 'POST', path: '/data/reveal', body: z.object({}), res: Revealed }),
  revealLogs: endpoint({ method: 'POST', path: '/data/reveal-logs', body: z.object({}), res: Revealed }),
  clear: endpoint({
    method: 'POST',
    path: '/data/clear',
    /** 只认能整类清空的那几类（shared/data.ts 的 CLEARABLE_KINDS）；工作目录、独立分支走下面的清理接口 */
    body: z.object({ kind: z.enum(CLEARABLE_KINDS) }),
    res: z.object({ ok: z.boolean() }),
  }),
  /** 查询参数 kinds：逗号分隔的类别。返回的备份文件界面原样存盘，只查它是面板导出的那种 */
  export: endpoint({
    method: 'GET',
    path: '/data/export',
    res: z.looseObject({
      app: z.literal('agent-panel'),
      kinds: z.array(z.string()),
      files: z.record(z.string(), z.string()),
    }),
  }),
  /** body 是用户选的备份文件，认不认得由服务端判（不是面板导出的回 400）；dir 是换下来的旧数据留在哪 */
  import: endpoint({
    method: 'POST',
    path: '/data/import',
    body: z.unknown(),
    res: z.object({ ok: z.boolean(), kinds: z.array(z.string()), files: z.number(), dir: z.string() }),
  }),
  /** 导入留下的旧数据，和上次没做完的导入 */
  imports: endpoint({ method: 'GET', path: '/data/imports', res: z.object({ items: z.array(ImportRecord) }) }),
  /** 「上次导入没做完，已换回」看过了，不再提示 */
  importsSeen: endpoint({
    method: 'POST',
    path: '/data/imports/seen',
    body: z.object({}),
    res: z.object({ ok: z.boolean() }),
  }),
  /** 把以前换下来的那份数据换回来（dir 取自 imports），现在的这份再留下；dir 是新留下的那份在哪 */
  importsRestore: endpoint({
    method: 'POST',
    path: '/data/imports/restore',
    body: z.object({ dir: z.string().min(1) }),
    res: Revealed,
  }),
  /** 数据和正在跑的面板对不对得上，有哪些升级前的备份 */
  version: endpoint({ method: 'GET', path: '/data/version', res: DataVersionState }),
  /** 还原一份升级前的备份（id 取自 version）：程序不换；换下来的数据留在 dir */
  restore: endpoint({
    method: 'POST',
    path: '/data/restore',
    body: z.object({ id: z.string().min(1) }),
    res: Revealed,
  }),

  /** 清理面板：对话工作目录 Top N + 构建产物（不扫独立分支） */
  cleanup: endpoint({ method: 'GET', path: '/data/cleanup', res: CleanupReport }),
  /** 独立分支的占用和可清清单：要跑 git、递归目录，只在用户点「检查」时取 */
  worktrees: endpoint({ method: 'GET', path: '/data/cleanup/worktrees', res: WorktreeCleanup }),
  /** 清一个对话的工作目录：只删目录内容，对话记录还在 */
  clearChat: endpoint({
    method: 'POST',
    path: '/data/cleanup/chat',
    body: z.object({ id: z.string().min(1) }),
    res: Cleared,
  }),
  clearWorktrees: endpoint({
    method: 'POST',
    path: '/data/cleanup/worktrees',
    body: z.object({}),
    res: z.object({ ok: z.boolean(), removed: z.number(), failed: z.number(), bytes: z.number() }),
  }),
  /** 不给 ids 就全清 */
  clearBuilds: endpoint({
    method: 'POST',
    path: '/data/cleanup/builds',
    body: z.object({ ids: z.array(z.enum(BUILD_IDS)).optional() }),
    res: Cleared,
  }),
}
