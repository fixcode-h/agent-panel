/**
 * Agent 要 cherry-pick、面板又认不出是不是用户要的时，弹授权卡让用户点（用户 2026-12-23：说了几遍「搬过去」还是被拒，
 * 不许再直接拦死）。规则键 cherry-pick:start，授权类型见 shared/grants/kinds.ts；
 * 什么时候要问在 server/exec/cherry-pick-asked.ts，用户自己说过要搬的不问
 */
import { CHERRY_PICK_RULE } from '../../shared/grants/kinds.ts'
import { t } from '../../shared/i18n.ts'
import { clip } from '../../shared/text.ts'
import type { AskCherryPick } from '../exec/cherry-pick-asked.ts'
import type { RequestCtx } from '../exec/panel-requests.ts'
import { grantGate } from './gate.ts'

export async function cherryPickGrant(
  ctx: RequestCtx,
  info: Parameters<AskCherryPick>[0],
  own?: Set<string>,
  /** 这次工具调用的取消信号：CLI 等不及掐断了调用，卡片跟着作废，不留一张点了也没人收结果的卡 */
  call?: AbortSignal,
): ReturnType<AskCherryPick> {
  const title = t('Agent 要把改动搬到「{name}」', { name: info.targets.join('」「') })
  const r = await grantGate(
    call ? { ...ctx, signal: AbortSignal.any([ctx.signal, call]) } : ctx,
    {
      rule: CHERRY_PICK_RULE,
      label: t('Cherry-pick 到目标'),
      title,
      detail: [
        t('要搬的改动：\n{what}', { what: clip(info.what, 2000) }),
        t('只搬到项目设置里的 cherry-pick 目标，不会提交到 P4，也不会推送。'),
      ].join('\n\n'),
      step: '',
      agentId: '',
      line: title,
      match: { kinds: ['other'], label: /cherry_pick/, running: true },
    },
    own,
  )
  // 点「允许」的同时调用断开了：没人收结果，也不去搬
  const gone = call?.aborted || (!r.allow && r.gone)
  if (r.allow && !gone)
    return { ok: true, info: r.message && r.via === 'user' ? `（用户同意时补充：${r.message}）` : '' }
  if (gone) return { ok: false, info: '请求作废了（对话被停止，或这次调用断开了）：没有 cherry-pick，目标没动。' }
  return {
    ok: false,
    info: `用户没有同意 cherry-pick${r.message ? `，说：${r.message}` : ''}。目标没动；按用户说的做，不要换个说法再调用。`,
  }
}
