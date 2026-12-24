import type { Task, TaskMessage, ToolUse } from '../../../shared/schema.ts'
import { setChild } from '../../../shared/children/task-child.ts'
import { settledSince } from '../../../shared/children/unaccepted.ts'
import { isPanelTool } from '../../../shared/end-turn.ts'
import { filesSince } from '../../../shared/review/edited-since.ts'
import { taskDeleted } from '../../../shared/task.ts'
import { placedFiles } from '../../attachments.ts'
import { diffNames, gitSnapshot } from '../../exec/git.ts'
import { generatedFile } from '../../exec/review-since.ts'
import { changedSomething } from '../../exec/turn-info.ts'
import { log } from '../../log.ts'
import { rel, taskChanges } from '../../own-changes.ts'
import { taskMap } from '../../runtime/task-state.ts'
import { keptEdits } from '../../turn/keep/since.ts'
import { settleTurn } from '../../turn/track.ts'
import { isGit, isolated } from '../helpers.ts'
import { editedAfter } from '../merge/fresh-changes.ts'
import { readTask } from '../read.ts'
import type { TasksScope } from '../scope.ts'

/**
 * 和父对话共用目录的子对话停下时，数一数还有几个改过的文件没被父对话收下，记在 task.child.unaccepted 上
 * （状态怎么读它见 shared/children/unaccepted.ts）。独立分支问 git 合没合回去就知道，共用目录没有分支可问：
 * 以前催过一次以后再停下就报「已完成」，父计划里等它的那一步也标完成，改动其实没人看过。
 * 从上一次了结（父对话收下、完成以后又被叫起来）算起；算不出来的按改文件的工具调用认，不当成没改
 */
export async function noteUnaccepted(sc: TasksScope, id: string): Promise<void> {
  const run = count(sc, id)
  counting.set(id, run)
  try {
    await run
  } finally {
    if (counting.get(id) === run) counting.delete(id)
  }
}

/** 正在数的。运行时（task-state 登记，对话删掉时跟着清）：重启时没有对话在跑，也就没有在数的 */
const counting = taskMap<Promise<void>>('children 正在数没收下的改动')

/**
 * 等它数完：一轮说完到数完要问 git、读留底，大仓库要几秒，这期间看上去是「已完成、收下过」。
 * 要按「收下了没有」放行的（等它合回的、排在它后面的）先等这里再读，不然又改了的也会放过去
 */
export const unacceptedCounted = async (id: string): Promise<void> => {
  await counting.get(id)?.catch(() => {})
}

/** 父对话名下的子对话，都数完了再读 */
export async function countedChildren(sc: TasksScope, parentId: string): Promise<Task[]> {
  await Promise.all((await sc.store.childrenOf(parentId)).map((k) => unacceptedCounted(k.id)))
  return sc.store.childrenOf(parentId)
}

async function count(sc: TasksScope, id: string): Promise<void> {
  const tk = await readTask(sc, id)
  if (!tk?.parentTaskId || !tk.projectId || tk.resolved || isolated(tk)) return
  // 这一轮改了什么在收尾时才记进消息
  await settleTurn(id)
  const since = settledSince(tk)
  const files = await leftFiles(sc, tk, since)
  const n = files.length && (await parentThere(sc, tk)) ? files.length : undefined
  if (n === tk.child?.unaccepted) return
  await sc.store.edit(
    id,
    (now) => {
      // 数的时候父对话正好收下、用户点了解决、又开了新的一轮：这个数已经过时
      if (now.resolved || isolated(now) || settledSince(now) !== since) return null
      setChild(now, { unaccepted: n })
      return { child: now.child }
    },
    { keepUpdatedAt: true },
  )
  const entry = sc.live.get(id)
  if (entry) entry.rev++
}

/** 用户在页面上撤了改动、撤回到前面：记着没收下的重新数一遍，撤光了就不再是「未完成」 */
export async function recountUnaccepted(sc: TasksScope, id: string): Promise<void> {
  if ((await readTask(sc, id))?.child?.unaccepted) await noteUnaccepted(sc, id)
}

/** 父对话归档、删掉了：没有人能收下，不挂着等它 */
async function parentThere(sc: TasksScope, tk: Task) {
  const dad = (await sc.store.list()).find((x) => x.id === tk.parentTaskId)
  return !!dad && !dad.archived && !taskDeleted(dad)
}

async function leftFiles(sc: TasksScope, tk: Task, since: string): Promise<string[]> {
  let dir = ''
  try {
    dir = await sc.taskDir(tk)
    if (dir) {
      const files = (await isGit(dir)) ? await inGit(tk, dir, since) : await inKept(tk, dir, since)
      if (files) return files
    }
  } catch (e) {
    log.warn('task', '读不出这个对话改了什么，按改文件的工具调用数', { task: tk.id, error: (e as Error).message })
  }
  return since ? editedAfter(tk, dir, since) : tk.changes.map((c) => c.path)
}

/** 不是 git 的看留底：编辑工具改的、命令里看得出动哪个文件的都在里面，改了又退回去的不在。没留底返回空 */
const inKept = async (tk: Task, dir: string, since: string) => (await keptEdits(tk, dir, since))?.map((c) => c.path)

/** git 项目：没了结过的看工作区和对话开始时的差；没拍过快照的（项目刚变成 git、快照拍不出来）返回空，按工具调用认 */
async function inGit(tk: Task, dir: string, since: string): Promise<string[] | undefined> {
  if (since) return tk.turnTrack?.mark ? againFiles(tk, dir, since) : undefined
  const now = await taskChanges(dir, tk)
  if (!now) return undefined
  // 开工时别人就改着没提交的文件，上面按增删行数比：它又改了同一行、数目没变就看不出来，拿每轮的快照再比一遍
  const dirty = Object.keys(tk.baseline).length ? await againFiles(tk, dir, '') : []
  const files = [...now.map((c) => c.path), ...dirty.filter((f) => f in tk.baseline)]
  return mineOnly(tk.messages, dir)([...new Set(files)])
}

/**
 * git 项目里父对话收下（since）以后又改了、现在还留着的，since 为空从头算：
 * 每轮的快照差都记在那一轮的总结上，命令改的也在里面
 */
async function againFiles(tk: Task, dir: string, since: string): Promise<string[]> {
  const turns = tk.messages.filter((m) => !m.turnChanges?.revertedAt && filesSince(m, since).length)
  if (!turns.length) return []
  const first = turns[0].turnChanges!
  const crossed = first.accepted
  // 一轮中间收下的，收下那一刻正在说的那条消息可能跨着两边：它的命令也算
  const later = tk.messages.filter((m) => m.at > since)
  const spoken = crossed ? tk.messages.filter((m) => m.at <= since && m.role === 'agent').slice(-1) : []
  const files = mineOnly([...spoken, ...later], dir)([...new Set(turns.flatMap((m) => filesSince(m, since)))])
  if (!files.length) return []
  // 改了又改回去的不算：和收下那一刻（没有就是之后第一次改之前）的样子比
  const now = await gitSnapshot(dir, placedFiles(tk)).catch(() => '')
  const from = crossed?.tree || first.spans[0]?.from
  const net = now && from ? await diffNames(dir, from, now) : null
  return files.filter((f) => !generatedFile(f) && (!net || net.has(f)))
}

/**
 * 快照差里没人点名的文件，是不是这个对话改的：同一个目录里父对话、用户也在改。这个对话跑过会改东西的命令、
 * 调过别的服务的工具，就算它改的；只读过、搜过的（调研、评审）只认它用编辑工具点名过的
 */
function mineOnly(messages: TaskMessage[], dir: string) {
  const tools = messages.flatMap((m) => m.tools ?? [])
  const named = new Set(tools.filter((x) => x.kind === 'edit' && !x.failed).map((x) => rel(dir, x.label.trim())))
  const blind = tools.some(blindEdit)
  return (files: string[]) => files.filter((f) => blind || named.has(f))
}

/** 可能改了文件、又看不出改的是哪个：会改东西的命令、MCP 工具（面板自己的不算） */
const blindEdit = (x: ToolUse) =>
  !isPanelTool(x) && (x.kind === 'run' ? changedSomething(x) : x.kind === 'other' && x.name === 'MCP')
