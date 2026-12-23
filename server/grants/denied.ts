/**
 * 拒绝也认「本对话不再询问」（用户 2026-12-23）：授权卡上勾着它点拒绝，同一个询问（shared/grants/ask-key.ts）之后直接按拒绝处理、
 * 不再弹卡。CLI 的权限请求（server/exec/ask-request.ts）和面板自己发起的授权（./gate.ts）都先问这里，再看有没有自动放行：
 * 用户点名拒绝过的这一个，比「所有命令都不再问」「跳过所有确认」这类笼统的放行具体，不能被它们盖过去。
 *
 * 用户的指令优先（ADR 0070）：用户在拒绝之后又发过话（发消息或者答了提问卡），这次可能就是他要的，回给 Agent 的说明里带上 request_override，
 * 用户在卡片上同意就撤掉那条拒绝并放行这一次。没发过话就是 Agent 自己又来要，不给这条路，免得换张卡接着弹
 */
import { deniedAsk, removeGrant } from '../../shared/grants/store.ts'
import { DENIED_GATE, overrideTip } from '../../shared/hooks/override.ts'
import { t } from '../../shared/i18n.ts'
import type { Task, TaskRequest } from '../../shared/schema.ts'
import { heardSince } from '../../shared/tasks/own-words.ts'
import { taskLog } from '../tasks/log.ts'
import { noteBlocked } from './blocked.ts'
import { hasPassed } from './passed.ts'

/** 交给 Agent 的说明（提示词，不翻译） */
const DENIED_BEFORE =
  '用户在这个对话里拒绝过这一个询问，并选了「本对话不再询问」，面板直接按拒绝处理，没有再弹给用户。' +
  '停下这个做法：不要重试，也不要换个写法、换个工具绕过去；确实需要的话，在回复里问用户，写清为什么需要，等用户决定。'
const OVERRIDE_DENIED =
  '用户刚拒绝过这次放行，并选了「本对话不再询问」，面板没有再弹卡。按门禁说的做；确实需要的话，在回复里问用户，等用户回话。'

export interface DeniedSpec {
  /** 「同一个询问」的键；没有就不会记过拒绝 */
  ask: string | undefined
  /** 是什么：命令原文、请求标题（放行卡和对话里那一行写） */
  title: string
  command?: string
  purpose?: TaskRequest['purpose']
}

/** 用户拒绝过这一个询问、还管用：返回回给 Agent 的说明；没有就返回 undefined，照常走自动放行、弹卡 */
export function deniedBefore(
  task: Pick<Task, 'id'> & Partial<Pick<Task, 'grants' | 'messages'>>,
  spec: DeniedSpec,
): string | undefined {
  const g = deniedAsk(task, spec.ask)
  if (!g) return undefined
  const drop = () => removeGrant(task as Task, g.rule)
  // 刚在放行卡上亲手允许过同一件事：以后点的为准，之前的拒绝作废
  if (hasPassed(task.id, spec.command, spec.ask)) {
    drop()
    return undefined
  }
  const spoke = heardSince(task.messages ?? [], g.at)
  // 放行卡（request_override）本身就是「用户要的」那条路：拒绝只管到用户下一次发话，之后照常弹，不然用户改了主意也没处点
  if (spec.purpose === 'override') {
    if (!spoke) return OVERRIDE_DENIED
    drop()
    return undefined
  }
  taskLog(task.id, '按用户之前的拒绝处理，没有弹卡', { title: spec.title.slice(0, 200), spoke })
  if (!spoke) return DENIED_BEFORE
  noteBlocked(task.id, DENIED_GATE, {
    name: t('你拒绝过的操作'),
    target: spec.title,
    reason: t('你在这个对话里拒绝过它，并选了「本对话不再询问」。'),
    ask: g.rule,
  })
  return DENIED_BEFORE + overrideTip(DENIED_GATE)
}

/** 对话里留的那一行（工具卡片认不出来时显示） */
export const deniedText = (title: string) => t('按你之前的拒绝处理，没有再问你：{title}', { title })
