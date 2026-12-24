/**
 * 回答工作流节点留下的「待你决定」（shared/flow/ask.ts）时，服务端要管的几件事：
 * - 运行已经停下：没有节点在等这个回答，不收、也不标成已回答，把原因交回页面（以前先标再交，交过去只回一句「已经结束了」，选择白点）
 * - 「按这个选择再做一次」：走 shared/flow/ask-again.ts 定的那条现成的路（退回到提问的节点重跑 / 发给发起它的对话）
 * - 交出去了才标成已回答
 */
import type { Task } from '../../shared/schema.ts'
import type { FlowAsk } from '../../shared/tasks/request.ts'
import { markFlowAsk } from '../../shared/flow/ask.ts'
import {
  flowAskAgainText,
  flowAskEnded,
  flowAskExit,
  flowAskHave,
  flowAskLetter,
  flowAskPairs,
  flowAskRoute,
} from '../../shared/flow/ask-again.ts'
import { t } from '../../shared/i18n.ts'
import { taskLog } from './log.ts'
import { currentTask, metaTask } from './read.ts'
import type { TasksScope } from './scope.ts'

type Refused = { error: string; status: 404 | 409 }

const gone = (): Refused => ({
  error: t('这次运行的记录已经删除，回答交不过去：要按你的选择做，新建一个对话，把问题和你的选择发过去'),
  status: 404,
})

/** 按服务端此刻的状态定这个问题的回答怎么走；title 是发起它的对话的标题 */
async function routeOf(s: TasksScope, run: Task, step: string) {
  const owner = run.flowRun?.owner ? await metaTask(s, run.flowRun.owner) : null
  const have = flowAskHave(run, await s.deps.workflows.list(), !!owner && !owner.deletedAt)
  return { route: flowAskRoute(run, step, have), title: owner?.title ?? '' }
}

/** 直接回答之前看一眼：运行已经停下（或记录没了）就不收，返回照实的说明；返回空是照常交出去 */
export async function flowAskRefused(s: TasksScope, run: Task | null, mid: string): Promise<Refused | undefined> {
  if (!run || run.deletedAt) return gone()
  const m = run.messages.find((x) => x.id === mid)
  if (!m?.flowAsk) return undefined
  const { route, title } = await routeOf(s, run, m.step)
  if (route.kind === 'live') return undefined
  return { error: `${flowAskEnded(run)}${flowAskExit(route, title)}`, status: 409 }
}

/** 标成已回答；已经答过（别的页面先答了）返回 false */
export async function markFlowAskAnswered(
  s: TasksScope,
  id: string,
  mid: string,
  answer: string,
  redo?: FlowAsk['redo'],
): Promise<boolean> {
  let done = false
  await s.store.edit(id, (tk) => {
    done = markFlowAsk(tk, mid, answer, new Date().toISOString(), redo)
    return done ? { messages: tk.messages } : null
  })
  const live = s.live.get(id)
  if (done && live) live.rev++
  if (done) taskLog(id, '回答待你决定', { message: mid, redo })
  return done
}

/** 没交出去：改回待回答，卡片和选择都还在 */
const unmark = (s: TasksScope, id: string, mid: string) =>
  s.store.edit(id, (tk) => {
    const m = tk.messages.find((x) => x.id === mid)
    if (!m?.flowAsk) return null
    m.flowAsk = { questions: m.flowAsk.questions }
    return { messages: tk.messages }
  })

/**
 * 发给发起它的对话。它那一轮已经停下、还在收尾时先等收完再发：这时发进去的只排在那一轮后面，
 * 那一轮是失败的话排着的会被丢掉（见 wake-conv.ts），用户点了等于没点
 */
async function toOwner(s: TasksScope, owner: string, title: string, letter: string) {
  const live = s.live.get(owner)
  if (live && live.task.status !== 'running') await live.done?.catch(() => {})
  try {
    await s.wakeConv(owner, letter, { by: 'user' })
  } catch (e) {
    // 在运行的页面上看到的，要写清是哪个对话
    throw new Error(t('没能发给发起它的对话「{title}」：{why}', { title, why: (e as Error).message }), { cause: e })
  }
}

/** 按这个选择再做一次 */
export async function flowAskAgain(
  s: TasksScope,
  id: string,
  mid: string,
  answers: string[],
): Promise<{ task: Task; to: 'rerun' | 'owner' } | Refused> {
  const run = await currentTask(s, id)
  if (!run || run.deletedAt) return gone()
  const m = run.messages.find((x) => x.id === mid)
  if (!m?.flowAsk) return { error: t('找不到这个问题，刷新一下页面再看'), status: 404 }
  const { route, title } = await routeOf(s, run, m.step)
  if (route.kind === 'live')
    return { error: t('这次运行又接着跑了，不用再做一次：直接回答就行，会交给它接着调整'), status: 409 }
  if (route.kind === 'none') return { error: `${flowAskEnded(run)}${flowAskExit(route, title)}`, status: 409 }
  const fa = m.flowAsk
  // 先占住再交：重跑、再起一次都贵，两个页面同时点也只做一次
  if (!(await markFlowAskAnswered(s, id, mid, flowAskPairs(fa, answers, 300), route.kind)))
    return { error: t('这个问题已经回答过了'), status: 409 }
  try {
    if (route.kind === 'rerun') {
      const text = flowAskAgainText(fa, answers)
      const r = await s.flowRuns.toNode(id, { node: route.step.id, text, attachments: [] })
      if ('error' in r) throw new Error(r.error)
    } else await toOwner(s, run.flowRun!.owner, title, flowAskLetter(run, route, fa, answers))
  } catch (e) {
    await unmark(s, id, mid)
    taskLog(id, '按选择再做一次没交出去', { message: mid, to: route.kind, error: e as Error })
    return { error: (e as Error).message, status: 409 }
  }
  return { task: (await currentTask(s, id)) ?? run, to: route.kind }
}
