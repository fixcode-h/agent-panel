/**
 * 用户放行的登记（ADR 0070）：门禁拦下时记下「拦了什么」，用户在 request_override 弹的卡片上同意后，
 * 同一个门禁在这个对话里放行一次。放行只认用户点的卡片，拦下的内容也由面板自己记，卡片上不显示 Agent 自报的操作。
 * 只在内存里：放行只管这一回合附近的那一次操作，服务重启后 CLI 进程也不在了，不用存盘（Task 上只放要存盘的数据）。
 * 例外是「没做完不收尾」：停在这里不是一次操作，放行管到用户下一次发话，记在 task.grants.released（shared/grants/store.ts）
 */
import { clearPassed, notePassed } from '../grants/passed.ts'
import type { HookFacts } from '../../shared/hooks/index.ts'
import { grantAllowed, releaseStop } from '../../shared/grants/store.ts'
import { gateRule } from '../../shared/grants/kinds.ts'
import type { Task } from '../../shared/schema.ts'
import { AFTER_GRANT, overrideTip } from '../../shared/hooks/override.ts'
import { t } from '../../shared/i18n.ts'
import type { RequestCtx } from '../exec/panel-requests.ts'
import { grantGate } from '../grants/gate.ts'
import { taskLog } from '../tasks/log.ts'
import { KEEP_GOING } from './keep-going.ts'

interface Blocked {
  /** 门禁的显示名（卡片标题用） */
  name: string
  /** 被拦下的操作：命令原文、要改的文件；收尾门禁没有 */
  target: string
  /** 门禁给的原因（不含放行提示） */
  reason: string
  at: number
}

/** 放行「没做完不收尾」以后该做什么：被拦下的不是一次工具调用，没有「重试」可言 */
const STOP_NOW = '现在直接结束这一轮，不用再调用工具。'

/** 放行有效期：同意后 Agent 马上重试，过了这么久还没用就作废，免得挂着放行到很久以后的另一次操作 */
const GRANT_MS = 10 * 60_000

// 对话 id → 门禁 → 最近一次拦下的记录 / 用户同意放行的时间
// 模块状态：运行时，钩子和 request_override 共用；重启后作废（CLI 进程也不在了，放行本来就只管眼前这一次）
const blocked = new Map<string, Map<string, Blocked>>()
// 模块状态：运行时，同上
const grants = new Map<string, Map<string, number>>()

const mapOf = <V>(m: Map<string, Map<string, V>>, taskId: string) => {
  let x = m.get(taskId)
  if (!x) m.set(taskId, (x = new Map()))
  return x
}

/** 被拦下的是什么：命令取原文，改文件取路径 */
export function targetOf(facts: HookFacts | undefined): string {
  const tool = facts?.tool
  if (!tool) return ''
  if (tool.kind === 'shell') return String(tool.input.command ?? '').trim()
  const paths = (tool.paths.length ? tool.paths : [tool.path]).filter(Boolean)
  return paths.length ? paths.join('\n') : tool.name
}

/** 用户放行过这个门禁、还没用掉（或选过不再询问）：只看不用，真要靠它过门禁时再调 gateDeny 用掉 */
export function gateReleased(task: GateTask, gate: string): boolean {
  const at = grants.get(task.id)?.get(gate)
  return grantAllowed(task, gateRule(gate)) || (at !== undefined && Date.now() - at <= GRANT_MS)
}

/** 门禁拦下时要看的对话：id 认放行登记，grants 认「本对话不再询问」（存盘的，重启后照样有效） */
type GateTask = Pick<Task, 'id'> & Partial<Pick<Task, 'grants'>>

/**
 * 门禁拦下时调：用户在卡片上选过「本对话不再询问」就一直放行；放行过一次（还没用掉、没过期）就用掉这次放行。
 * 放行都返回空串；否则记下拦了什么，返回原因加上「用户要求的就请用户放行」那一句
 */
export function gateDeny(task: GateTask, gate: string, name: string, target: string, reason: string): string {
  if (!reason) return ''
  const taskId = task.id
  if (grantAllowed(task, gateRule(gate))) {
    taskLog(taskId, '用户选过本对话不再询问，门禁不拦', { gate, target: target.slice(0, 200) })
    return ''
  }
  const mine = grants.get(taskId)
  const at = mine?.get(gate)
  if (at !== undefined) {
    mine!.delete(gate)
    if (Date.now() - at <= GRANT_MS) {
      taskLog(taskId, '用户放行，门禁这一次不拦', { gate, target: target.slice(0, 200) })
      // CLI 自己的权限确认紧跟着会为同一条命令再问一次：记下来，那边认一次（server/grants/passed.ts）
      notePassed(taskId, target)
      return ''
    }
  }
  mapOf(blocked, taskId).set(gate, { name, target, reason, at: Date.now() })
  return reason + overrideTip(gate)
}

/** 对话结束、删除时清掉（server 侧调用；漏清也只占一点内存，放行有有效期） */
export function clearOverrides(taskId: string) {
  blocked.delete(taskId)
  grants.delete(taskId)
  clearPassed(taskId)
}

/**
 * request_override：弹卡请用户放行这个门禁刚拦下的那次操作。卡片上的操作和原因取面板记下的，
 * 用户的要求取 Agent 转述的（标明是 Agent 说的）。同意后记下放行，Agent 重试同一个操作时放行一次
 */
export async function overrideRequest(
  ctx: RequestCtx,
  input: { gate: string; reason: string },
  own?: Set<string>,
): Promise<{ ok: boolean; info: string }> {
  const gate = input.gate.trim()
  // 只有对话自己能请放行（子任务没有这个工具），放行的就是整个对话停在这里
  const stopHere = gate === KEEP_GOING
  const b = blocked.get(ctx.task.id)?.get(gate)
  if (!b)
    return {
      ok: false,
      info: `这个对话里「${gate || '（没写 gate）'}」最近没有拦过你：gate 填拦下你的那条说明里给的名字；没被拦就照常做，不用请求放行。`,
    }
  if (!input.reason.trim())
    return { ok: false, info: 'reason 必填：写用户的原话或怎么要求的，用户要看到你凭什么请求放行。' }
  const r = await grantGate(
    ctx,
    {
      // 同一类 = 同一个门禁（shared/grants/kinds.ts）；卡上给不给「本对话不再询问」由页面按设置决定
      rule: gateRule(gate),
      label: t('「{name}」拦下的操作', { name: b.name }),
      purpose: 'override',
      title: t('Agent 请求放行：{name}', { name: b.name }),
      detail: [
        b.target ? t('被拦下的操作：\n{target}', { target: b.target.slice(0, 2000) }) : '',
        t('门禁的原因：{reason}', { reason: b.reason.replace(/^【面板】/, '').slice(0, 600) }),
        t('Agent 说你要求的：{reason}', { reason: input.reason.trim().slice(0, 600) }),
        stopHere
          ? t(
              '不勾「本对话不再询问」放行到你下一次发话：这之前面板不再拦它停下、也不再催它；勾着允许，之后这个对话里都不再拦、不再催。',
            )
          : t('不勾「本对话不再询问」只放行这一次；勾着允许，之后这个对话里这个门禁都不再拦。'),
      ]
        .filter(Boolean)
        .join('\n\n'),
      step: '',
      agentId: '',
    },
    own,
  )
  if (!r.allow && r.gone) return { ok: false, info: '请求作废了（对话被停止）：没有放行。' }
  if (!r.allow)
    return {
      ok: false,
      info: `用户没有放行${r.message ? `，说：${r.message}` : ''}。按门禁说的做，不要绕开。`,
    }
  blocked.get(ctx.task.id)?.delete(gate)
  const extra = AFTER_GRANT[gate] ? ` ${AFTER_GRANT[gate]}` : ''
  // 本对话不再询问：规则记进对话（回答接口的 applyAnswer 也会记，这里再记一次，不依赖回答从哪条路进来）
  if (r.always) {
    taskLog(ctx.task.id, '用户选了本对话不再询问', { gate, target: b.target.slice(0, 200) })
    return {
      ok: true,
      info: `用户同意放行「${b.name}」，并且这个对话里之后都不再拦${r.message ? `（用户补充：${r.message}）` : ''}：${stopHere ? STOP_NOW : '现在重试刚才被拦下的那个操作。'}${extra}`,
    }
  }
  if (stopHere) {
    releaseStop(ctx.task)
    ctx.changed(true)
    taskLog(ctx.task.id, '用户同意放行', { gate, until: '用户下一次发话' })
    return {
      ok: true,
      info: `用户同意放行「${b.name}」${r.message ? `（用户补充：${r.message}）` : ''}：到用户下一次发话之前，面板不再拦你停下、也不再催。${STOP_NOW}`,
    }
  }
  mapOf(grants, ctx.task.id).set(gate, Date.now())
  taskLog(ctx.task.id, '用户同意放行', { gate, target: b.target.slice(0, 200) })
  return {
    ok: true,
    info: `用户同意放行「${b.name}」这一次${r.message ? `（用户补充：${r.message}）` : ''}：现在重试刚才被拦下的那个操作，10 分钟内有效，只放行一次。${extra}`,
  }
}
