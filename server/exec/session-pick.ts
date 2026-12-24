/**
 * 这一轮接哪个 CLI 会话：续接、分叉到某一轮，还是开新会话并带上之前的对话。
 * 从 runner.ts 拆出来（文件行数上限，见 docs/lessons/file-caps.md）；只读任务，不改任务
 */
import type { Settings, Task } from '../../shared/schema.ts'
import type { BuildOptions, getCli } from '../../shared/clis.ts'
import { t } from '../../shared/i18n.ts'
import { lastRunOf, sessionChanged, sessionMoved } from '../../shared/task.ts'
import { stepSessionChanged } from '../../shared/tasks/step-session.ts'
import { apiSwitchedText, cliSwitchedText } from './recovery.ts'
import { carryPrompt } from './transcript.ts'

/** 前六项就是 resolveTarget 算出来的「这一轮用哪个 CLI、模型、目录」，调用方整个展开传进来 */
export interface SessionPickInput {
  def: NonNullable<ReturnType<typeof getCli>>
  cliId: string
  model: string
  effort: string | undefined
  cwd: string
  /** 这个 CLI 的设置：只看这一轮走的接口（账号登录时没有） */
  cs: { api?: { id: string } }
  task: Task
  /** 设置里的全部接口，说明里写名字用 */
  apis: Pick<Settings['apis'][number], 'id' | 'name'>[]
  sessionKey: string
  /** 对话自己的一轮（不属于节点） */
  chat: boolean
  /** 压缩上下文：没有触发它的用户消息（审查有，就是「审查改动」那一条） */
  compact: boolean
  prewarm: boolean
  /** 接口拒绝了旧会话的历史时，调用方带过来的之前的对话 */
  retryCarry: string
}

export function pickSession(x: SessionPickInput) {
  const { task, sessionKey, cwd, chat, compact, prewarm, def, cliId, model, effort, retryCarry } = x
  const api = x.cs.api?.id ?? ''
  let resume: string | undefined = task.sessions[sessionKey]
  let fork: BuildOptions['fork']
  let carry = ''
  // 触发这一轮的用户消息：结束后在它上面记下这一轮在 CLI 会话里的位置（预热没有触发消息）
  const asker =
    chat && !compact && !prewarm ? [...task.messages].reverse().find((m) => m.role === 'user' && !m.step) : undefined
  const rewind = chat ? task.rewind : undefined
  // 对话中途换了 CLI、（不能中途换模型的 CLI 换了）模型或（不支持中途换强度的 CLI 换了）思考强度：
  // 原来的会话接不上，开新会话把之前的对话带过去。
  // 会话开在别的目录里（中途开了独立分支）也接不上：多数 CLI 的会话按目录存，换了目录 --resume 找不到。
  // 子任务一样要查：父对话开了独立分支后，子任务的会话还留在原目录。能跨目录续接的（resumeAnyDir）照样续接
  const moved = sessionMoved(task, sessionKey, cwd, chat, def.resumeAnyDir)
  const switched =
    chat && (sessionChanged(task, cliId, model, effort, def.effortBoundSession, def.modelSwitch, api) || moved)
  // 节点、子任务：原来的会话是别的 CLI、别家供应商开的（换到了备用、改了三档以后接着跑）
  const stale = !chat && stepSessionChanged(task, sessionKey, { cli: cliId, api }, def.modelSwitch)
  if (switched) resume = undefined
  // 它们没有「对话记录」可带：会话在别的目录里、是别家开的就丢掉，这次用完整提示新开一个
  else if (moved || stale) resume = undefined
  if (retryCarry) {
    // 接口拒绝了旧会话的历史：丢掉它重开，把之前的对话带上
    resume = undefined
    carry = retryCarry
  } else if (rewind || switched) {
    const th = rewind?.through ?? null
    resume = undefined
    if (rewind?.summary) carry = `## 之前对话的摘要\n${rewind.summary}`
    else if (switched) {
      // 开了独立分支后接着做：触发这一轮的是面板，不是新的用户消息，上一轮的要求和回复都要带过去
      const upto = asker && !moved ? task.messages.indexOf(asker) : task.messages.length
      carry = carryPrompt(task, upto)
    } else if (th && def.fork === 'turn' && th.id) [resume, fork] = [th.session, { turnId: th.id }]
    else if (th && def.fork === 'end' && th.end) [resume, fork] = [th.session, { end: th.end }]
    // 只能分叉到某一轮之前（Pi）：按丢掉的第一轮截，那一轮要和留下的在同一个会话里
    else if (th && def.fork === 'before' && rewind?.cut?.id && rewind.cut.session === th.session)
      [resume, fork] = [th.session, { before: rewind.cut.id }]
    else if (th && rewind?.latest && def.fork !== 'none') [resume, fork] = [th.session, {}]
    else {
      // CLI 截不了会话，或者不知道该截在哪：开新会话，把留下的对话（这条要求之前的）带上；撤到第一条的没有要带的
      const upto = asker ? task.messages.indexOf(asker) : task.messages.length
      if (task.messages.slice(0, upto).some((m) => m.role === 'user' && !m.step)) carry = carryPrompt(task, upto)
    }
  }
  // 续接的会话里有别的模型（或接口）留下的历史：接口可能不认，报请求无效时按「拒绝了历史」退回带文字重开。
  // 不能只看「上一条回复是不是同一个模型」：换完第一句碰上限流、断网也会留下一条新模型的失败记录，下一句才被拒就认不出来了。
  // 新模型已经接着这份历史想过、调过工具的不算：历史每次请求都整份发，要拒第一次就拒了，之后的「请求无效」是别的原因
  //（图片太大、内容被审核），这时丢会话会让做到一半的活从头重来。所以给的是函数，出错那一刻再看
  const foreign = ({ run }: Task['messages'][number]) =>
    run?.cli === cliId && (run.model !== model || (run.api !== undefined && run.api !== api))
  const mixed = () => {
    if (!chat || !resume) return false
    const own = (m: Task['messages'][number]) => m.run?.cli === cliId && worked(m)
    const last = [...task.messages].reverse().find((m) => foreign(m) || own(m))
    return !!last && foreign(last)
  }
  const note = switched ? switchNote(x, api, moved) : stale ? staleNote(x, api) : ''
  return { resume, fork, carry, asker, rewind, mixed, note, stale }
}

/** 节点、子任务换了谁来跑、旧会话丢掉了：写在它自己下面的那一行 */
function staleNote({ def, apis }: SessionPickInput, api: string) {
  const who = api ? `${apis.find((a) => a.id === api)?.name ?? api}（${def.name}）` : def.name
  return t('这一步换成 {who} 来做，原来的会话接不上：开了新会话，按完整的要求重新做，已经改好的文件还在。', { who })
}

/** 模型在这条回复里真的干过活：想过，或者调过工具（有耗时）。只有文字的不算，CLI 把接口的报错也当一句话写出来 */
const worked = (m: Task['messages'][number]) =>
  !!m.thinking || m.tools.some((x) => x.ms !== undefined && x.kind !== 'compact')

/** 换了 CLI、或者换模型时跨了接口，旧会话接不上：写进对话的那一行；别的情况是空串 */
function switchNote({ task, sessionKey, def, cliId, model, apis }: SessionPickInput, api: string, moved: boolean) {
  if (task.sessionCli && task.sessionCli !== cliId)
    return task.sessions[sessionKey] ? cliSwitchedText(task.sessionCli, cliId) : ''
  const last = lastRunOf(task, cliId)
  if (moved || !last || last.model === model || def.modelSwitch !== 'sameApi' || last.api === api) return ''
  const name = (id: string) => (id ? (apis.find((a) => a.id === id)?.name ?? id) : t('账号登录'))
  const note = apiSwitchedText(def.name, last.api === undefined ? undefined : name(last.api), name(api))
  // 预热时说过、那个进程没等到消息就退了：换完还没有新回复，发消息这一轮不再说第二遍
  const since = task.messages.slice(task.messages.lastIndexOf([...task.messages].reverse().find((m) => m.run)!))
  return since.some((m) => m.text === note) ? '' : note
}
