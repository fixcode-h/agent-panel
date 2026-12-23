/**
 * 用户放行的登记（ADR 0070）：门禁拦下时记下「拦了什么」，用户在 request_override 弹的卡片上同意后，
 * 同一个门禁在这个对话里放行一次。放行只认用户点的卡片，拦下的内容也由面板自己记，卡片上不显示 Agent 自报的操作。
 * 只在内存里：放行只管这一回合附近的那一次操作，服务重启后 CLI 进程也不在了，不用存盘（Task 上只放要存盘的数据）。
 * 例外是「没做完不收尾」：停在这里不是一次操作，放行管到用户下一次发话，记在 task.grants.released（shared/grants/store.ts）
 */
import { blockedOf, clearBlocked, noteBlocked, type Blocked } from '../grants/blocked.ts'
import { notePassed } from '../grants/passed.ts'
import type { HookFacts } from '../../shared/hooks/index.ts'
import { addGrant, grantAllowed, grantOf, releaseStop, removeGrant } from '../../shared/grants/store.ts'
import { gateRule, rememberOn } from '../../shared/grants/kinds.ts'
import type { Task } from '../../shared/schema.ts'
import { AFTER_GRANT, DENIED_GATE, overrideTip } from '../../shared/hooks/override.ts'
import { t } from '../../shared/i18n.ts'
import { clip } from '../../shared/text.ts'
import type { RequestCtx } from '../exec/panel-requests.ts'
import { deniedSaid, grantGate } from '../grants/gate.ts'
import { loadedSettings } from '../settings.ts'
import { taskLog } from '../tasks/log.ts'
import { KEEP_GOING } from './keep-going.ts'

/** 放行「没做完不收尾」以后该做什么：被拦下的不是一次工具调用，没有「重试」可言 */
const STOP_NOW = '现在直接结束这一轮，不用再调用工具。'

/** 放行有效期：同意后 Agent 马上重试，过了这么久还没用就作废，免得挂着放行到很久以后的另一次操作 */
const GRANT_MS = 10 * 60_000

// 对话 id → 门禁 → 用户同意放行的时间（最近一次拦下了什么在 server/grants/blocked.ts）
// 模块状态：运行时，钩子和 request_override 共用；重启后作废（CLI 进程也不在了，放行本来就只管眼前这一次）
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

/** 卡片标题里写被拦下的是什么：点完以后的记录、「放行规则」、子对话授权行都只显示标题，只写门禁名看不出是哪一个 */
const what = (target: string) => clip(target, 120, { oneLine: true })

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
  noteBlocked(taskId, gate, { name, target, reason })
  return reason + overrideTip(gate)
}

/**
 * 用户拒绝过、选了不再询问的操作（server/grants/denied.ts），后来用户又提起：弹卡问要不要撤掉那条拒绝。
 * 同意了紧接着的重试不再弹第二张卡（server/grants/passed.ts 按询问的键认）；没有「这一类以后都放行」，卡上不给勾选框
 */
async function askAgain(ctx: RequestCtx, b: Blocked & { ask: string }, reason: string, own?: Set<string>) {
  const r = await grantGate(
    ctx,
    {
      rule: '',
      label: '',
      purpose: 'override',
      title: t('Agent 请求放行你拒绝过的：{what}', { what: what(b.target) }),
      detail: [
        t('被拦下的操作：\n{target}', { target: b.target.slice(0, 2000) }),
        b.reason,
        t('Agent 说你要求的：{reason}', { reason: reason.slice(0, 600) }),
        t('允许后撤掉那条拒绝，这一次直接放行；之后再遇到会照常问你。'),
      ].join('\n\n'),
      step: '',
      agentId: '',
    },
    own,
  )
  if (!r.allow && r.gone) return { ok: false, info: '请求作废了（对话被停止）：没有放行。' }
  const target = b.target.slice(0, 200)
  clearBlocked(ctx.task.id, DENIED_GATE)
  if (!r.allow) {
    // 又拒绝了一次：时间换成现在，用户下次发话之前不再给 Agent 这条路，免得一直弹
    addGrant(ctx.task, b.ask, { denied: true, label: grantOf(ctx.task, b.ask)?.label ?? target })
    return { ok: false, info: `用户没有放行${deniedSaid(r)}。不要重试，也不要换个写法绕过去。` }
  }
  removeGrant(ctx.task, b.ask)
  notePassed(ctx.task.id, b.ask)
  ctx.changed(true)
  taskLog(ctx.task.id, '用户同意放行之前拒绝过的操作', { target })
  return {
    ok: true,
    info: `用户同意了，之前那条拒绝已经撤掉${r.message ? `（用户补充：${r.message}）` : ''}：现在重试刚才那个操作，一分钟内有效，只放行一次。`,
  }
}

/**
 * 卡片正文最后一句：点「允许」管多大范围。卡上给不给「本对话不再询问」由页面按设置和授权类型决定
 * （web/src/components/tasks/GrantActions.tsx），这里用同一个判断：没有勾选框的卡上不能再说「不勾……」
 */
function scopeText(rule: string, stopHere: boolean): string {
  const box = rememberOn(rule, loadedSettings()?.grantRemember)
  if (stopHere)
    return box
      ? t(
          '不勾「本对话不再询问」放行到你下一次发话：这之前面板不再拦它停下、也不再催它；勾着允许，之后这个对话里都不再拦、不再催。',
        )
      : t('允许后放行到你下一次发话：这之前面板不再拦它停下、也不再催它。')
  return box
    ? t('不勾「本对话不再询问」只放行这一次；勾着允许，之后这个对话里这个门禁都不再拦。')
    : t('允许只放行这一次，之后再拦下还会来问你。')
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
  const b = blockedOf(ctx.task.id, gate)
  if (!b)
    return {
      ok: false,
      info: `这个对话里「${gate || '（没写 gate）'}」最近没有拦过你：gate 填拦下你的那条说明里给的名字；没被拦就照常做，不用请求放行。`,
    }
  if (!input.reason.trim())
    return { ok: false, info: 'reason 必填：写用户的原话或怎么要求的，用户要看到你凭什么请求放行。' }
  if (b.ask) return askAgain(ctx, { ...b, ask: b.ask }, input.reason.trim(), own)
  const r = await grantGate(
    ctx,
    {
      // 同一类 = 同一个门禁（shared/grants/kinds.ts）
      rule: gateRule(gate),
      // 拒绝只记「这个门禁拦下的这个操作」：详情里 Agent 转述的理由每次措辞不同，不能算进去
      same: `${gate}\n${b.target}`,
      label: t('「{name}」拦下的操作', { name: b.name }),
      purpose: 'override',
      // 门禁名写在详情里：放标题前面，窄的地方先被截掉的就是命令。拦收尾的门禁（没做完不收尾、评审）没有具体的操作，写门禁名
      title: t('Agent 请求放行：{what}', { what: b.target ? what(b.target) : b.name }),
      detail: [
        b.target ? t('被「{name}」拦下的操作：\n{target}', { name: b.name, target: b.target.slice(0, 2000) }) : '',
        t('门禁的原因：{reason}', { reason: b.reason.replace(/^【面板】/, '').slice(0, 600) }),
        t('Agent 说你要求的：{reason}', { reason: input.reason.trim().slice(0, 600) }),
        scopeText(gateRule(gate), stopHere),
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
      info: `用户没有放行${deniedSaid(r)}。按门禁说的做，不要绕开。`,
    }
  clearBlocked(ctx.task.id, gate)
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
