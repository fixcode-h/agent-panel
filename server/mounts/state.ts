/** 「挂载到 Agent」页的整份状态（形状见 shared/mounts/schema.ts）：每个 Agent 一行，加上所有能挂的条目 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import { CLIS, type CliDefinition } from '../../shared/clis.ts'
import type { McpServer } from '../../shared/library.ts'
import { skillOfItem } from '../../shared/mounts/items.ts'
import type { AgentMount, MountLedger } from '../../shared/mounts/ledger.ts'
import { checkedIds, type MountPicks } from '../../shared/mounts/picks.ts'
import {
  brokenProblems,
  type MountAgentRow,
  type MountProblem,
  type MountsState,
  type MountStatus,
} from '../../shared/mounts/schema.ts'
import { expandHome } from '../cli/extras.ts'
import { panelToolsServer } from '../external/entry-server.ts'
import { pageMcp } from '../secrets/mcp.ts'
import { sharedDocState } from '../shared-doc/index.ts'
import { mountRoot } from './dir/paths.ts'
import { mountEntries, serverNameOf, type MountEntry } from './items/index.ts'
import { NO_MOUNT, readLedger } from './ledger.ts'
import { loadPicks, picksOf } from './picks.ts'
import { planAgent, type AgentPlan } from './plan.ts'
import { inspectWrites, plannedWrites } from './pointers/index.ts'

const MASK = '••••'
const masked = (rec: Record<string, string>) => Object.fromEntries(Object.keys(rec).map((k) => [k, MASK]))

function forPage(sv: McpServer): McpServer {
  const [{ command, args, url }] = pageMcp({ servers: [{ ...sv, clis: [] }] }).servers
  return { ...sv, command, args, url, env: masked(sv.env), headers: masked(sv.headers) }
}

/**
 * 预览「会写什么」用的 MCP 条目。不发凭据：还没发过的只写条目名；发过的、用户自己的把密钥换成点——
 * 页面上只是看写在哪、跑什么，凭据不出服务端。写在启动参数、地址里的令牌照 MCP 页的规矩遮（server/secrets/mcp.ts）
 */
async function previewServers(plan: AgentPlan, m: AgentMount | undefined): Promise<McpServer[]> {
  const out: McpServer[] = []
  for (const e of plan.entries) {
    const name = serverNameOf(e)
    if (!name) continue
    const client = m?.clients[e.item.id]
    const got = await e.server!({ cli: plan.def.id, cliName: plan.def.name, ...(client && { client }), peek: true })
    const sv = got?.server ?? {
      name,
      transport: 'stdio' as const,
      command: 'node',
      args: ['…'],
      env: {},
      url: '',
      headers: {},
    }
    out.push(forPage(sv))
  }
  // 凭据在另一个文件里，条目本身没有要遮的，取它也不会新发凭据
  if (plan.viaPanel) out.push(await panelToolsServer(plan.def))
  return out
}

function statusOf(def: CliDefinition, m: AgentMount | undefined, problems: MountProblem[]): MountStatus {
  const bad = brokenProblems(problems).length > 0
  if (!m) return bad ? 'broken' : 'unmounted'
  if (m.via === 'doc' && def.mount) return 'legacy'
  return bad ? 'broken' : 'mounted'
}

/** 旧挂法的技能目录里有、按现在的勾选换成新挂法会少掉的 */
async function lostSkills(plan: AgentPlan): Promise<string[]> {
  const listed = (await sharedDocState()).skills.filter((s) => s.listed).map((s) => s.name)
  return listed.filter((n) => !plan.skills.has(n))
}

async function rowOf(def: CliDefinition, a: { all: MountEntry[]; picks: MountPicks; ledger: MountLedger }) {
  const m = a.ledger.agents[def.id]
  const picks = picksOf(a.picks, def.id)
  const plan = await planAgent(def, { all: a.all, picks, mount: m })
  // 没挂的只看有没有别处写的面板标记；「被别的文件顶替」这类等挂了才说得上
  const problems = (await inspectWrites(def, m ?? NO_MOUNT)).filter((p) => m || p.code === 'extra')
  const status = statusOf(def, m, problems)
  const items = a.all.map((e) => e.item)
  const { blocked } = plan.facts
  // 冲突只列会撞上的：改过的那份让这一个挂不了，所以按「没有它时会不会勾上」算
  const rest = Object.fromEntries(Object.entries(blocked).filter(([, why]) => why !== 'installed'))
  const wanted = checkedIds(items, picks, { caps: plan.facts.caps, blocked: rest })
  const wantedSkills = new Set([...wanted].map(skillOfItem))
  const seen = new Set(picks.seen)
  const mounted = m?.via === 'native' && !m.leaving
  const row: MountAgentRow = {
    cli: def.id,
    name: def.name,
    native: plan.native,
    status,
    installed: existsSync(path.dirname(expandHome(def.globalDoc!))),
    ...(m && { at: m.at }),
    skillCall: def.mount?.skillCall ?? '{name}',
    caps: [...plan.facts.caps],
    checked: items.filter((it) => plan.checked.has(it.id)).map((it) => it.id),
    fresh: mounted ? items.filter((it) => !it.blocked && !seen.has(it.id)).map((it) => it.id) : [],
    blocked,
    problems,
    writes: await plannedWrites({
      def,
      dir: plan.dir,
      ...(plan.block !== undefined && { block: plan.block }),
      skills: [...plan.skills.keys()],
      servers: await previewServers(plan, m),
      guards: plan.guards.length > 0,
    }),
    conflicts: plan.facts.conflicts.filter((c) => wantedSkills.has(c.skill)),
    copies: plan.facts.conflicts.filter((c) => c.state === 'same' && !wantedSkills.has(c.skill)).map((c) => c.skill),
    ...(status === 'legacy' && { lost: await lostSkills(plan) }),
  }
  return row
}

export async function buildState(): Promise<MountsState> {
  const [all, picks, ledger] = [await mountEntries(), await loadPicks(), await readLedger()]
  const agents: MountAgentRow[] = []
  for (const def of CLIS) if (def.globalDoc) agents.push(await rowOf(def, { all, picks, ledger }))
  return { dir: mountRoot(), items: all.map((e) => e.item), agents, categoryOf: picks.categoryOf }
}
