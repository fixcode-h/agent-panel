/**
 * 把一个 Agent 挂成算好的样子（ADR 0113）：生成挂载目录、发凭据、写指向、记账；以及全部撤掉。
 * 顺序固定：先备好目录里的内容，再写指向——指向写上去的那一刻内容必须已经在；撤的时候反过来。
 * 都不排队，只由 ./index.ts 在队列里调
 */
import { existsSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import type { CliDefinition } from '../../shared/clis.ts'
import type { McpServer } from '../../shared/library.ts'
import { t } from '../../shared/i18n.ts'
import type { AgentMount } from '../../shared/mounts/ledger.ts'
import type { AgentPicks } from '../../shared/mounts/picks.ts'
import type { MountProblemCode } from '../../shared/mounts/schema.ts'
import { retryBusy } from '../disk/busy-retry.ts'
import { panelToolsServer } from '../external/entry-server.ts'
import { dropKey, ensureKey } from '../external/keys.ts'
import { log } from '../log.ts'
import { takeOldExternal } from '../mcp-library/external.ts'
import { clearSame } from './conflicts.ts'
import { layoutFiles, MCP_FILE } from './dir/layouts.ts'
import { agentMountDir } from './dir/paths.ts'
import { writeTree } from './dir/write-tree.ts'
import { releaseGone, type MountEntry } from './items/index.ts'
import { readLedger, writeLedger } from './ledger.ts'
import { planAgent, type AgentPlan } from './plan.ts'
import { applyWrites, inspectWrites, undoWrites, type PointResult } from './pointers/index.ts'

const DOC = 'AGENTS.md'

export const CHANGED = () => t('面板写的那几处里有被改过的，确认后再继续')

async function saveMount(cli: string, m: AgentMount | undefined) {
  const ledger = await readLedger()
  if (m) ledger.agents[cli] = m
  else delete ledger.agents[cli]
  await writeLedger(ledger)
}

interface Servers {
  servers: McpServer[]
  /** 条目 id → 接入方 id */
  clients: Record<string, string>
  /** 这一次新发的凭据：没写成要作废 */
  issued: { entry: MountEntry; client: string }[]
  /** 有挂着的一组现在取不到（插件还没登记上）：配置照旧，等它登记了再来 */
  pending: boolean
}

/** 向各来源取要写的 MCP 条目；带着上次的凭据去取，没有的才发新的 */
async function resolveServers(plan: AgentPlan, m: AgentMount | undefined): Promise<Servers> {
  const out: Servers = { servers: [], clients: {}, issued: [], pending: false }
  try {
    for (const e of plan.entries) {
      if (!e.server) continue
      const had = m?.clients[e.item.id]
      const got = await e.server({ cli: plan.def.id, cliName: plan.def.name, ...(had && { client: had }) })
      if (!got) {
        if (had) out.clients[e.item.id] = had
        out.pending ||= !!had
        continue
      }
      out.servers.push(got.server)
      if (!got.client) continue
      out.clients[e.item.id] = got.client
      if (got.client !== had) out.issued.push({ entry: e, client: got.client })
    }
    if (plan.viaPanel) out.servers.push(await panelToolsServer(plan.def))
    return out
  } catch (e) {
    await takeBack(out.issued)
    throw e
  }
}

async function takeBack(issued: Servers['issued']) {
  for (const x of issued)
    await x.entry.release?.(x.client).catch((e) => log.warn('mounts', '作废凭据失败', { error: (e as Error).message }))
}

/**
 * 不再用的凭据：gone 是要作废的，等账记好了再作废（没记成时配置退回去，还得用它）。
 * 来源不在了的（插件关了）先留在账上：再打开时接着用原来那一个，它的对话和任务都跟着凭据
 */
function sortClients(all: MountEntry[], old: Record<string, string>, now: Record<string, string>) {
  const kept: Record<string, string> = { ...now }
  const gone: Servers['issued'] = []
  for (const [id, client] of Object.entries(old)) {
    if (now[id] === client) continue
    const entry = all.find((x) => x.item.id === id)
    if (entry?.release) gone.push({ entry, client })
    else if (!(id in kept)) kept[id] = client
  }
  return { kept, gone }
}

/** 要用接入凭据的：经面板入口的工具、自动保护 */
const needsKey = (plan: AgentPlan) => plan.viaPanel || plan.guards.length > 0

/** 接入凭据在指向写上去之前备好；用不着的等指向撤掉了再删（见调用处） */
const readyKey = async (plan: AgentPlan) => {
  if (needsKey(plan)) await ensureKey(plan.def, plan.guards)
}

/** 删不掉（文件被占着）不影响已经写好的配置：没有指向再用它，下次重新生成时再删 */
const dropAgentKey = (cli: string) =>
  dropKey(cli).catch((e) => log.warn('mounts', '接入凭据没能删掉，下次再清', { cli, error: (e as Error).message }))

/** 生成它在挂载目录里的那一份；keepMcp：条目这一刻取不到，插件带的 .mcp.json 照旧 */
async function writeAgentDir(plan: AgentPlan, servers: McpServer[], keepMcp = false) {
  const want = layoutFiles({ def: plan.def, skills: plan.skills, servers, guards: plan.guards.length > 0 })
  want.set(DOC, Buffer.from(plan.doc, 'utf8'))
  if (keepMcp) {
    const old = await readFile(`${plan.dir}/${MCP_FILE}`).catch(() => undefined)
    if (old) want.set(MCP_FILE, old)
  }
  return writeTree(plan.dir, want, { secret: (rel) => rel === MCP_FILE })
}

export const dropAgentDir = (cli: string) =>
  retryBusy(() => rm(agentMountDir(cli), { recursive: true, force: true }), 5).catch((e) =>
    log.warn('mounts', '挂载目录没能删掉，下次再清', { cli, error: (e as Error).message }),
  )

interface PointerArgs {
  mount?: AgentMount
  force?: boolean
  /** 记账；没记成配置跟着退回 */
  commit: (r: PointResult) => Promise<void>
}

/** 写指向并记账。以前「一键接入」的同名条目先让开，写成了作废它的凭据，没写成放回原处 */
async function writePointers(plan: AgentPlan, servers: McpServer[], a: PointerArgs) {
  const old = await takeOldExternal(
    plan.def.id,
    servers.map((sv) => sv.name),
  )
  try {
    await applyWrites(pointInput(plan, servers), a.mount, !!a.force, a.commit)
    old.done()
  } catch (e) {
    await old.restore()
    throw e
  }
}

const pointInput = (plan: AgentPlan, servers: McpServer[]) => ({
  def: plan.def,
  dir: plan.dir,
  ...(plan.block !== undefined && { block: plan.block }),
  skills: [...plan.skills.keys()],
  servers,
  guards: plan.guards.length > 0,
})

export interface MountInput {
  all: MountEntry[]
  picks: AgentPicks
  mount?: AgentMount
  force?: boolean
  /** 用户点的（不是后台跟着变）：以前「安装到 Agent」装过、没改过的同名技能移进回收站 */
  clear?: boolean
}

/** 新的已经写好了才移走以前装的那份，中途失败不会两头都没有 */
async function clearInstalled(plan: AgentPlan) {
  const same = plan.facts.conflicts.filter((c) => c.state === 'same' && plan.skills.has(c.skill))
  if (same.length) await clearSame(plan.def.id, same)
}

/** 用户点了挂载、换成新的、重新写，或改了勾选：整份重写。失败时配置退回原样（applyWrites 管），新发的凭据作废 */
export async function mountNow(def: CliDefinition, a: MountInput): Promise<void> {
  const plan = await planAgent(def, a)
  const got = await resolveServers(plan, a.mount)
  const fresh = !existsSync(plan.dir)
  try {
    await writeAgentDir(plan, got.servers, got.pending)
    await readyKey(plan)
    const { kept, gone } = sortClients(a.all, a.mount?.clients ?? {}, got.clients)
    const [via, at] = [plan.native ? ('native' as const) : ('doc' as const), new Date().toISOString()]
    const commit = (r: PointResult) => saveMount(def.id, { via, at, ...r, clients: kept })
    await writePointers(plan, got.servers, { mount: a.mount, force: a.force, commit })
    await takeBack(gone)
  } catch (e) {
    await takeBack(got.issued)
    if (fresh) await dropAgentDir(def.id)
    // 本来就没挂着：没有指向在用它
    if (!a.mount) await dropAgentKey(def.id)
    throw e
  }
  if (!needsKey(plan)) await dropAgentKey(def.id)
  await clearInstalled(plan)
}

/** 有这几种问题时不去动指向：用户改过、删过的地方，不经他点就写回去等于替他做主 */
const HANDS_OFF: MountProblemCode[] = ['changed', 'missing', 'unreadable', 'extra']

/**
 * 后台跟着内容变（升级、技能和插件变了、改了约定）：挂载目录总是换成最新的；指向只在没有问题时更新，
 * 只有文字指路的不更新指向（那一段里没有会过期的内容）。返回有没有变
 */
export async function refreshNow(def: CliDefinition, a: MountInput & { mount: AgentMount }): Promise<boolean> {
  const old = a.mount
  const plan = await planAgent(def, a)
  const got = await resolveServers(plan, old)
  let changed = false
  try {
    const tree = await writeAgentDir(plan, got.servers, got.pending)
    changed = tree.written.length + tree.removed.length > 0
    if (!plan.native) return changed
    const hands = got.pending || (await inspectWrites(def, old)).some((p) => HANDS_OFF.includes(p.code))
    await readyKey(plan)
    const save = async (next: AgentMount) => {
      if (JSON.stringify(next) === JSON.stringify(old)) return
      await saveMount(def.id, next)
      changed = true
    }
    if (hands) {
      // 配置没动，里面用着的凭据都不能作废；新发的记下来，下次接着用
      await save({ ...old, clients: { ...old.clients, ...got.clients } })
    } else {
      const { kept, gone } = sortClients(a.all, old.clients, got.clients)
      await writePointers(plan, got.servers, { mount: old, commit: (r) => save({ ...old, ...r, clients: kept }) })
      await takeBack(gone)
    }
    // 没动配置的不能删：里面那一条还在，删了凭据它就一直报错
    if (!hands && !needsKey(plan)) await dropAgentKey(def.id)
  } catch (e) {
    await takeBack(got.issued)
    throw e
  }
  if (a.clear) await clearInstalled(plan)
  return changed
}

/** 撤掉写过的每一处；用户改过的（没 force）留着、账上也留着那几条，其余全撤 */
export async function unmountNow(cli: string, m: AgentMount, a: { all: MountEntry[]; force?: boolean }) {
  const { left } = await undoWrites(cli, m, !!a.force, (rest) =>
    saveMount(cli, rest.length ? { ...m, writes: rest, clients: {}, leaving: true } : undefined),
  )
  // 留着的只有说明文字和链接时，没有哪一处还会来连面板
  if (!left.some((w) => w.kind !== 'doc' && w.kind !== 'link')) await dropAgentKey(cli)
  const { kept, gone } = sortClients(a.all, m.clients, {})
  await takeBack(gone)
  for (const [id, client] of Object.entries(kept))
    log.info('mounts', '插件没开着，发给这个 Agent 的凭据等它打开时作废', { cli, id, taken: releaseGone(id, client) })
  // 还有指着它的就留着目录，免得那几处指到一个不存在的地方
  if (!left.length) await dropAgentDir(cli)
  return left
}
