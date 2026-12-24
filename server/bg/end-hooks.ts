import type { BgEndHook } from '../../shared/host/build.ts'
import { jobDigestText, jobMs, type BgJob } from '../background.ts'

/**
 * 后台命令结束时回调发起方（shared/host/build.ts 的 BgEndHook）：自建工具交给后台跑时靠它记「跑完了」，
 * 插件订阅的「项目工具跑完」（UE 插件 Lua 编译后通知 GameTest 重开 PIE）才不漏掉跑得久的那几次。
 * 回调只在内存里（函数存不了盘）：面板跑到一半重启，那一次就不回调了。
 * 一条命令可以登记几个：排在它后面的编译也要知道它结束了（server/external/sources/build.ts），不能把发起方的那个顶掉。
 */
const hooks = new Map<string, BgEndHook[]>() // 模块状态：后台命令编号 → 结束回调，命令结束时取走

export function holdEnd(jobId: string, hook: BgEndHook) {
  hooks.set(jobId, [...(hooks.get(jobId) ?? []), hook])
}

/** 后台命令置终态时调（server/tasks/jobs.ts 的 onSettle）：有登记的回调就调一次并去掉 */
export function fireEnd(job: BgJob) {
  const list = hooks.get(job.id)
  if (!list) return
  hooks.delete(job.id)
  const summary = jobDigestText(job).split('\n').filter(Boolean).at(-1) ?? ''
  for (const hook of list)
    try {
      hook({ ok: job.state === 'done', ms: jobMs(job), summary })
    } catch (e) {
      // 回调方（自建工具记运行、插件订阅）出错不影响后台命令本身的结果，但要留痕
      console.warn(`[background] 后台命令结束回调出错：${(e as Error).message}`)
    }
}
