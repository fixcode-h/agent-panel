/**
 * 设置 →「数据」的内存曲线和「AI 分析」：从面板唯一的那份采样历史（server/exec/proc-stats.ts）里取，
 * 和对话的进程面板、内存曲线同一个来源、同一个算法（登记的 CLI 连同它们的整棵进程树）。
 * 这里不自己采样、也没有定时器：以前另有一套只算 CLI 进程本身，同一批进程两处差几百 MB。
 */
import { arch, cpus, platform, release, totalmem } from 'node:os'
import { getHeapStatistics } from 'node:v8'
import type { MemorySample, MemoryUsage } from '../shared/data.ts'
import { MEMORY_TOPIC, formatBytes, memoryBrief } from '../shared/memory.ts'
import { PANEL_BOOT, memoryHistory, takeSample, type StoredSample } from './exec/proc-stats.ts'
import { registerFixTopic } from './fix.ts'
import { getSettings } from './settings.ts'

/** 设置页看最近两小时：至少能看到最近一小时的变化，看趋势时还能往前比一段 */
const KEEP_MS = 2 * 60 * 60_000
const DEFAULT_SECONDS = 30

/** 采样间隔在设置里改（范围由 schema 管）；读不到设置时按 30 秒 */
export async function sampleIntervalMs() {
  const s = await getSettings().catch(() => null)
  return (s?.memorySampleSeconds ?? DEFAULT_SECONDS) * 1000
}

/** 历史里的一个点 → 设置页的一个点。旧版本记的点没有面板自己的堆、external，返回 undefined 跳过 */
function toSample(s: StoredSample): MemorySample | undefined {
  if (!s.self || !s.cli) return undefined
  return { at: new Date(s.t).toISOString(), rss: s.server, ...s.self, child: s.cli.rss }
}

export interface MemorySource {
  snapshot: () => Promise<MemoryUsage>
}

export function memorySource(deps: {
  running: () => number
  scale: () => Promise<{ tasks: number; chats: number; projects: number }>
  /** 采样历史（测试里换一份） */
  history?: () => StoredSample[]
}): MemorySource {
  return {
    async snapshot() {
      const from = Date.now() - KEEP_MS
      const list = (deps.history ?? memoryHistory)().filter((s) => s.t >= from && toSample(s))
      // 第一次采样还没采完就打开了页面：现采一个。历史里只有重启前的点时也要采，不能把那时的数字当成现在的
      if (list[list.length - 1]?.self?.boot !== PANEL_BOOT) list.push(await takeSample({ running: deps.running() }))
      const samples = list.map((s) => toSample(s)!)
      const latest = samples[samples.length - 1]
      const scale = await deps.scale().catch(() => ({ tasks: 0, chats: 0, projects: 0 }))
      return {
        memory: latest,
        samples,
        sampling: { intervalMs: await sampleIntervalMs(), keepMs: KEEP_MS },
        uptimeMs: Math.round(process.uptime() * 1000),
        child: { processes: list[list.length - 1].cli!.pids, bytes: latest.child },
        scale: { ...scale, running: latest.running },
      }
    },
  }
}

/**
 * 「AI 分析」的内存体检：服务端补上这台机器的运行环境（Node 版本、V8 堆上限、CPU / 内存），
 * 体检要做什么、按什么顺序回答在 shared/memory.ts 的 memoryBrief 里。
 */
registerFixTopic(MEMORY_TOPIC, {
  context: () => {
    const heap = getHeapStatistics()
    return [
      memoryBrief(),
      '',
      `运行环境：Node ${process.version}（V8 堆上限 ${formatBytes(heap.heap_size_limit)}），${platform()} ${release()} ${arch()}，${cpus().length} 核，物理内存 ${formatBytes(totalmem())}。`,
      '上面的采样是面板自己记的：面板进程的 RSS / 堆 / external / ArrayBuffer，以及面板拉起的 CLI 连同它们起的子进程（MCP 服务、命令行）合计内存；间隔在设置里改（默认 30 秒），给出最近两小时的点。',
    ].join('\n')
  },
})
