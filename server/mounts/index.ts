/**
 * 「挂载到 Agent」（ADR 0108、0113）：用户在面板里点了才往 Agent 的配置里写，只写指向，内容都在面板的挂载目录里；
 * 写过的每一处记在账上（./ledger.ts），卸下照账撤，用户改过的留着。
 *
 * 这里是对外的入口：挂载、卸下、改勾选、内容变了重新生成。全部在一个队列里排着做，
 * 不会两边同时改同一个目录或同一份配置。算该挂什么在 ./plan.ts，写在 ./apply.ts，页面状态在 ./state.ts
 */
import { readFile } from 'node:fs/promises'
import { getCli, type CliDefinition } from '../../shared/clis.ts'
import { t } from '../../shared/i18n.ts'
import { MOUNT_FILES } from '../../shared/external/files.ts'
import { MOUNT_CATEGORIES } from '../../shared/mounts/categories.ts'
import type { AgentMount } from '../../shared/mounts/ledger.ts'
import { applyPicks, checkedIds, resetPicks, type AgentPicks } from '../../shared/mounts/picks.ts'
import type { MountsState } from '../../shared/mounts/schema.ts'
import { bridgeScript } from '../external/bridge/source.ts'
import { externalChanged } from '../external/entry-file.ts'
import { hookScript } from '../external/hook/source.ts'
import { log } from '../log.ts'
import { resourceChanged } from '../page-events.ts'
import { hasSharedDoc, writeSharedDoc } from '../shared-doc/index.ts'
import { onReset } from '../store.ts'
import { CHANGED, mountNow, refreshNow, unmountNow } from './apply.ts'
import { hookScriptPath, mountRoot, unmountScriptPath } from './dir/paths.ts'
import { unmountScript } from './dir/unmount-script.ts'
import { putFile } from './dir/write-tree.ts'
import { mountEntries, type MountEntry } from './items/index.ts'
import { mountOf, NO_MOUNT, readLedger } from './ledger.ts'
import { agentFacts, loadPicks, picksOf, saveCategory, savePicks } from './picks.ts'
import { holdMounted } from './plan.ts'
import { inspectWrites } from './pointers/index.ts'
import { buildState } from './state.ts'

export { mountsStillHere } from './still-here.ts'

let queue: Promise<unknown> = Promise.resolve() // 模块状态：运行时，挂载相关的读写排队，不并发改同一份配置

function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const p = queue.then(fn)
  queue = p.catch(() => {})
  return p
}

/** 用户点的改动：别的标签页、MCP 页的「外面也用」跟着换 */
async function change(fn: () => Promise<void>): Promise<void> {
  try {
    await enqueue(fn)
  } finally {
    await noteChecked()
    resourceChanged('mounts')
  }
}

const defOf = (cli: string) => {
  const d = getCli(cli)
  if (!d?.globalDoc) throw new Error(t('这个 Agent 没有全局说明文件，挂载不了：{cli}', { cli }))
  return d
}

/** 用户没确认之前，被改过的、不是这本账写的都不动 */
async function rejectChanged(def: CliDefinition, m: AgentMount | undefined) {
  const problems = await inspectWrites(def, m ?? NO_MOUNT)
  if (problems.some((p) => p.code === 'changed' || p.code === 'extra')) throw new Error(CHANGED())
}

/** 挂载目录里还放着的几个程序：文件 → 内容从哪取 */
const scripts = (): [string, () => Promise<string>][] => [
  // 清理脚本：面板文件夹被直接删掉之前没卸下的，靠它收拾
  [unmountScriptPath(), unmountScript],
  // 转接程序：两家配置里的 panel-tools 那一条启动的就是它
  [`${mountRoot()}/${MOUNT_FILES.bridge}`, bridgeScript],
  // 钩子程序：两家配置里的自动保护启动的就是它
  [hookScriptPath(), hookScript],
]

/** 内容一样就不动：转接程序可能正被开着的会话跑着。要在写指向之前放好 */
async function placeScripts() {
  for (const [file, text] of scripts())
    try {
      const want = Buffer.from(await text(), 'utf8')
      const now = await readFile(file).catch(() => undefined)
      if (!now?.equals(want)) await putFile(file, want)
    } catch (e) {
      log.warn('mounts', '挂载目录里的程序没能放好', { file, error: (e as Error).message })
    }
}

interface PickChange {
  set?: Record<string, boolean>
  reset?: boolean
  seen?: boolean
}

/** 算出改完的勾选：联动照 shared/mounts/picks.ts；动过的条目算看过了 */
async function nextPicks(
  def: CliDefinition,
  all: MountEntry[],
  m: AgentMount | undefined,
  old: AgentPicks,
  c: PickChange,
) {
  const items = all.map((e) => e.item)
  const set = c.set ?? {}
  const base = c.reset ? resetPicks(old) : old
  const next = Object.keys(set).length ? applyPicks(items, base, await agentFacts(def, all, m), set).picks : base
  const seen = c.seen ? items.map((it) => it.id) : [...old.seen, ...Object.keys(set)]
  return { ...next, seen: [...new Set(seen)].sort() }
}

/** 挂载，或把旧挂载换成新的、把坏了的重写一遍；picks 是挂载前顺手改的勾选 */
export function mountAgent(cli: string, o: { force?: boolean; picks?: Record<string, boolean> } = {}): Promise<void> {
  return change(async () => {
    const def = defOf(cli)
    const m = await mountOf(cli)
    if (!o.force) await rejectChanged(def, m)
    const all = await mountEntries()
    const old = picksOf(await loadPicks(), cli)
    const picks = def.mount ? await nextPicks(def, all, m, old, { set: o.picks, seen: true }) : old
    await placeScripts()
    // 已经挂着的重新写：插件的入口还没登记上时那一组照旧，不然凭据会跟着换，它的对话和任务就找不回来了
    const input = { all: holdMounted(all, m), mount: m }
    try {
      await mountNow(def, { ...input, picks, force: o.force })
    } catch (e) {
      // 目录里已经是新勾的样子、带着刚作废的凭据：照原来的勾选换回去
      if (m?.via === 'native' && !m.leaving) await refreshNow(def, { ...input, mount: m, picks: old }).catch(() => {})
      throw e
    }
    if (def.mount) await savePicks(cli, picks)
    log.info('mounts', `已挂载到 ${def.name}`, { via: def.mount ? 'native' : 'doc' })
  })
}

/** 卸下：照账全撤。有被改过的先抛错让界面问用户，force 时一起撤 */
export function unmountAgent(cli: string, o: { force?: boolean } = {}): Promise<void> {
  return change(async () => {
    const def = getCli(cli)
    const m = await mountOf(cli)
    if (def && !o.force) await rejectChanged(def, m)
    if (!m && !o.force) return
    await unmountNow(cli, m ?? NO_MOUNT, { all: await mountEntries(), force: o.force })
    log.info('mounts', `已从 ${def?.name ?? cli} 卸下`)
  })
}

/** 全部卸下：用户改过的那几处不动，留在账上、在页面上逐个确认 */
export function unmountAll(): Promise<void> {
  return change(async () => {
    const { agents } = await readLedger()
    if (!Object.keys(agents).length) return
    const all = await mountEntries()
    // 一个撤不了（配置读不通、定义没了）不挡住别的：都试一遍，最后一起说
    const failed: string[] = []
    for (const [cli, m] of Object.entries(agents))
      await unmountNow(cli, m, { all }).catch((e) =>
        failed.push(`${getCli(cli)?.name ?? cli}：${(e as Error).message}`),
      )
    if (failed.length) throw new Error(failed.join('\n'))
  })
}

/** 改勾选。挂着的马上换挂载目录里的内容；换不成时勾选和目录都退回原样 */
export async function setPicks(cli: string, c: PickChange): Promise<void> {
  const changed = await enqueue(async () => {
    const def = defOf(cli)
    const m = await mountOf(cli)
    const all = await mountEntries()
    const old = picksOf(await loadPicks(), cli)
    const picks = await nextPicks(def, all, m, old, c)
    const touched = JSON.stringify([picks.on, picks.off]) !== JSON.stringify([old.on, old.off])
    // 旧挂载要等用户点「换成新的」：那以前勾选只记下来
    if (touched && m && !m.leaving && (m.via === 'native' || !def.mount)) {
      const input = { all: holdMounted(all, m), mount: m }
      try {
        await refreshNow(def, { ...input, picks, clear: true })
      } catch (e) {
        await refreshNow(def, { ...input, picks: old }).catch(() => {}) // 退回也失败时，抛第一次的原因更有用
        throw e
      }
    }
    await savePicks(cli, picks)
    return touched
  })
  // 只是看过了（去掉「新」）不用告诉别处：正开着的页面这一次还留着「新」标
  if (!changed) return
  await noteChecked()
  resourceChanged('mounts')
}

/** 把条目挪到别的分类；null 恢复原来的 */
export async function setCategory(id: string, category: string | null): Promise<void> {
  if (category && !MOUNT_CATEGORIES.some((c) => c.id === category))
    throw new Error(t('没有这个分类：{id}', { id: category }))
  await change(async () => void (await saveCategory(id, category)))
}

let waiting: Promise<void> | undefined // 模块状态：运行时，已经排上、还没开始的那一次刷新，后来的直接等它

/**
 * 内容变了之后重新生成（启动、技能和插件变了、改了约定、全局说明、MCP 库）：挂载目录换成最新的，
 * 没被用户动过的指向跟着更新。后台排队，失败只记日志；同时来的几次合成一次
 */
export function refreshMounts(): Promise<void> {
  waiting ??= enqueue(async () => {
    waiting = undefined
    try {
      await refreshAll()
    } catch (e) {
      log.warn('mounts', `重新生成挂载目录失败：${(e as Error).message}`)
    }
    await noteChecked()
    resourceChanged('mounts')
  })
  return waiting
}

// 整份换了数据（导入备份、还原）：勾选、技能、约定都可能变了，挂着的跟着换
onReset(() => void refreshMounts())

async function refreshAll() {
  const agents = Object.entries((await readLedger()).agents)
  // 旧挂法指向的那一份：还有人指着它（或以前自己拿去用过）就继续更新，里面的技能路径带版本号
  if (agents.some(([, m]) => m.via === 'doc') || hasSharedDoc()) await writeSharedDoc()
  const live = agents.flatMap(([cli, m]) => {
    const def = getCli(cli)
    // 旧挂载等用户点「换成新的」；卸了一半的等他确认
    const old = m.via === 'doc' && !!def?.mount
    return def?.globalDoc && !old && !m.leaving ? [{ def, m }] : []
  })
  if (!live.length) return
  await placeScripts()
  const all = await mountEntries()
  const picks = await loadPicks()
  for (const { def, m } of live)
    try {
      await refreshNow(def, { all: holdMounted(all, m), picks: picksOf(picks, def.id), mount: m })
    } catch (e) {
      log.warn('mounts', `更新挂载到 ${def.name} 的内容失败：${(e as Error).message}`)
    }
}

/** 「挂载到 Agent」页的整份状态。排在队列里取：不会读到写了一半的样子 */
export const mountsState = (): Promise<MountsState> => enqueue(buildState)

type Checked = Map<string, ReadonlySet<string>>
const NONE: ReadonlySet<string> = new Set() // 模块状态：常量，加载后不改
let checked: Promise<Checked> | undefined // 模块状态：缓存，挂载、勾选、条目一变就重算，丢了重算

/** 只算新挂法的；旧挂载、卸了一半的配置里没有能用的那一条 */
async function readChecked(): Promise<Checked> {
  const { agents } = await readLedger()
  const live = Object.entries(agents).flatMap(([cli, m]) => {
    const def = getCli(cli)
    return def?.mount && m.via === 'native' && !m.leaving ? [{ def, m }] : []
  })
  const out: Checked = new Map()
  if (!live.length) return out
  const entries = await mountEntries()
  const picks = await loadPicks()
  for (const { def, m } of live) {
    const all = holdMounted(entries, m)
    const items = all.map((e) => e.item)
    out.set(def.id, checkedIds(items, picksOf(picks, def.id), await agentFacts(def, all, m)))
  }
  return out
}

function recheck(): Promise<Checked> {
  const next = readChecked()
  checked = next
  // 没算出来（文件正被占着）：不留着这次的错，下一次有人问再算
  next.catch((e) => {
    if (checked === next) checked = undefined
    log.warn('mounts', '勾着哪些条目没算出来', { error: (e as Error).message })
  })
  return next
}

/** 挂载、勾选、条目变了之后调：重算勾着哪些，开着的转接程序跟着重新拉清单 */
async function noteChecked() {
  await recheck().catch(() => {})
  externalChanged()
}

/**
 * 这个 Agent 现在勾着的条目 id，没挂载时为空。外面的每次调用都要查（ADR 0114），所以不排队、读内存里留的那一份：
 * 排队的话，正在写配置时要等 CLI 查版本，几秒起
 */
export async function checkedItems(cli: string): Promise<ReadonlySet<string>> {
  return (await (checked ?? recheck())).get(cli) ?? NONE
}
