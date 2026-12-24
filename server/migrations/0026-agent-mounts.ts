import { existsSync } from 'node:fs'
import path from 'node:path'
import { CLIS } from '../../shared/clis.ts'
import { t } from '../../shared/i18n.ts'
import { skillItemId } from '../../shared/mounts/items.ts'
import { AgentMount, type MountLedger } from '../../shared/mounts/ledger.ts'
import { MountPicks } from '../../shared/mounts/picks.ts'
import { readJson, writeJsonAtomic } from '../store.ts'
import { liftSkillsOff } from './0025-retired-skills.ts'
import type { Migration } from './index.ts'

type Raw = Record<string, unknown>
const isObj = (x: unknown): x is Raw => !!x && typeof x === 'object' && !Array.isArray(x)

/** 旧账本的一条：只有全局说明里的那一块。读不懂的返回空 */
function liftRecord(v: unknown): AgentMount | undefined {
  if (!isObj(v)) return undefined
  const { file, hash, style, pad, at } = v
  const p = AgentMount.safeParse({
    via: 'doc',
    at: typeof at === 'string' ? at : '',
    writes: [{ kind: 'doc', file, hash, style, ...(pad !== undefined && { pad }) }],
    // 旧账没记文件是不是面板新建的；旧版卸下时空了就删，照旧
    created: [file],
  })
  return p.success ? p.data : undefined
}

/**
 * 旧账本（CLI → 一条）换成新的（version 2）。已经是新的原样留着；退回旧版本又挂载过的话，
 * 旧程序会把它的那一条直接写在新账本的最外层，也一起收进来
 */
export function liftMountLedger(raw: unknown): MountLedger {
  const src = isObj(raw) ? raw : {}
  const agents: Raw = src.version === 2 && isObj(src.agents) ? { ...src.agents } : {}
  for (const [cli, v] of Object.entries(src)) {
    const m = cli in agents ? undefined : liftRecord(v)
    if (m) agents[cli] = m
  }
  return { version: 2, agents: agents as MountLedger['agents'] }
}

/** 旧的「不列进技能索引」所有 Agent 共用一份：每个能挂的 Agent 都记成没勾；已经有自己勾选的不动 */
export function offToPicks(raw: unknown, names: string[], clis: string[]): MountPicks | undefined {
  const p = MountPicks.safeParse(raw ?? {})
  if (!p.success || !names.length) return undefined
  const todo = clis.filter((cli) => !p.data.agents[cli])
  if (!todo.length) return undefined
  const off = [...new Set(names)].map(skillItemId).sort()
  for (const cli of todo) p.data.agents[cli] = { on: [], off, seen: [] }
  return p.data
}

/**
 * 2026-12-24「挂载到 Agent」换成原生的挂法（ADR 0113）：
 * - 挂载的账本从「一个 Agent 一条、只记那一块」换成写过的每一处都记。只换格式，Agent 的配置一处不动：
 *   旧的那一段照旧有效，用户在挂载页点了「换成新的」才写新的；
 * - 以前关掉的技能记成每个 Agent 都没勾。shared-doc.json 里的原样留着：还没换过来的那份技能目录按它列
 */
export const agentMounts: Migration = {
  version: 26,
  name: 'agent-mounts',
  older: () => t('「挂载到 Agent」新挂上的技能和工具：旧版本里看不到、也卸不下来，退回之前先卸下'),
  async run(ctx) {
    const ledgerFile = path.join(ctx.dataDir, 'config/agent-mounts.json')
    const ledger = await readJson(ledgerFile).catch(() => undefined)
    if (ledger !== undefined) {
      const next = liftMountLedger(ledger)
      if (JSON.stringify(next) !== JSON.stringify(ledger)) {
        await ctx.backup(ledgerFile)
        await writeJsonAtomic(ledgerFile, next, false, 0o600)
        ctx.log(`挂载的账本换成新格式：${Object.keys(next.agents).join('、') || '没有挂着的'}`)
      }
    }
    const doc = await readJson(path.join(ctx.dataDir, 'config/shared-doc.json')).catch(() => undefined)
    if (!isObj(doc)) return
    // 下线的技能名照 0025 的办法去掉；用户自己恰好叫这个名字的留着
    const copy = { ...doc }
    liftSkillsOff(copy, (name) => existsSync(path.join(ctx.dataDir, 'user-skills', name, 'SKILL.md')))
    const names = Array.isArray(copy.skillsOff) ? copy.skillsOff.filter((x): x is string => typeof x === 'string') : []
    const picksFile = path.join(ctx.dataDir, 'config/mount-picks.json')
    const picks = offToPicks(
      await readJson(picksFile).catch(() => undefined),
      names,
      CLIS.filter((d) => d.globalDoc).map((d) => d.id),
    )
    if (!picks) return
    await ctx.backup(picksFile)
    await writeJsonAtomic(picksFile, picks, false, 0o600)
    ctx.log(`以前不列进技能索引的 ${names.length} 个技能，记成每个 Agent 都没勾`)
  },
}
