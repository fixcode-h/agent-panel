/**
 * 启动时检查挂着的 Agent（ADR 0113）：CLI 升级、用户改配置、别的工具清理都可能把面板写的那几处弄没，
 * 在面板外用的人不会回来看挂载页，所以有问题弹一次提示。自己写的、没被动过的过期内容不算问题：
 * 前面的 refreshMounts 已经换成最新的了。
 *
 * 同一个问题只提醒一次：提醒过的记在缓存里，问题变了（多了一处、换了原因）才再提醒；好了就忘掉，再坏会再说
 */
import path from 'node:path'
import type { MountAlert } from '../../shared/live/mount-problem.ts'
import { brokenProblems, type MountAgentRow } from '../../shared/mounts/schema.ts'
import { log } from '../log.ts'
import { addPageFeed, signalPages } from '../page-events.ts'
import { CACHE_DIR, readJson, writeJsonAtomic } from '../store.ts'
import { mountsState } from './index.ts'
import { readLedger } from './ledger.ts'

const FILE = path.join(CACHE_DIR, 'mount-alerts.json')

/** 问题的身份：哪几处、什么毛病。报错原文不算（用户改到一半时每次都不一样） */
const idOf = (row: MountAgentRow) =>
  row.problems
    .map((p) => `${p.code} ${p.file}${p.code === 'unreadable' ? '' : ` ${p.detail ?? ''}`}`)
    .sort()
    .join('\n')

/** told 是提醒过的（cli → 问题的身份）；返回这次要提醒的和新的记录 */
export function newAlerts(rows: MountAgentRow[], told: Record<string, string>) {
  // 没挂的不提醒：文件里有别的数据目录写的标记，不是这个面板的事，挂载页上看得到
  const bad = rows
    .map((r) => ({ ...r, problems: brokenProblems(r.problems) }))
    .filter((r) => r.at !== undefined && r.problems.length)
  return {
    alerts: bad
      .filter((r) => told[r.cli] !== idOf(r))
      .map((r): MountAlert => ({ cli: r.cli, name: r.name, codes: [...new Set(r.problems.map((p) => p.code))] })),
    told: Object.fromEntries(bad.map((r) => [r.cli, idOf(r)])),
  }
}

let waiting: MountAlert[] = [] // 模块状态：运行时，查出来时一个页面都没开，等连上再弹

export async function checkMounts(): Promise<void> {
  try {
    if (!Object.keys((await readLedger()).agents).length) return
    const old = ((await readJson(FILE).catch(() => undefined)) ?? {}) as Record<string, string>
    const { alerts, told } = newAlerts((await mountsState()).agents, old)
    if (JSON.stringify(told) !== JSON.stringify(old)) await writeJsonAtomic(FILE, told)
    if (!alerts.length) return
    log.warn('mounts', '挂载到 Agent 的几处有问题', { agents: alerts.map((a) => `${a.name}：${a.codes.join('、')}`) })
    if (!signalPages({ type: 'mount-alert', alerts })) waiting = alerts
  } catch (e) {
    log.warn('mounts', '检查挂载失败', { error: (e as Error).message })
  }
}

addPageFeed(async (send) => {
  const alerts = waiting
  waiting = []
  if (alerts.length) await send('mount-alert', { type: 'mount-alert', alerts })
  return () => {}
})
