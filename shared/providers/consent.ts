/**
 * 选了哪家的模型会连带决定用哪个 CLI 跑，而各 CLI「执行命令前问不问用户」不一样：Claude Code 默认会问，Pi 没有确认环节。
 * 用户挑的是模型，不一定知道把确认也换掉了，所以选择器、三档、备用顺序和换备用时写的那一行都要说明白。
 * 只看这一轮实际用的权限档在 CLI 定义里的字段，不看是哪个 CLI
 */
import { getCli } from '../clis.ts'
import { t } from '../i18n.ts'
import type { Settings } from '../settings-schema.ts'
import { agentPermission, agentRun } from '../settings.ts'
import type { RunSource } from './route.ts'

type Source = RunSource & { permission?: string }

/** 这样跑会不会不问就执行命令：没有确认环节的（noAsk），或者用户自己选了「跳过所有确认」（autoAllow） */
export function skipsAsk(a: Source, settings: Settings): boolean {
  const run = agentRun(a, settings)
  const p = getCli(run.cli)?.permissions.find((x) => x.id === agentPermission(a, settings))
  return !!p && !!(p.noAsk || p.autoAllow)
}

/** 从 from 换成 to 会不会少了确认：原来会问、换过去不问。原来就不问的不用再说 */
export const losesAsk = (from: Source, to: Source, settings: Settings) =>
  !skipsAsk(from, settings) && skipsAsk(to, settings)

/** 没有确认环节的 CLI 要写的那一句；用户自己选了「跳过所有确认」的不提醒，那是他要的 */
export function noAskText(a: Source, settings: Settings): string {
  const def = getCli(agentRun(a, settings).cli)
  const p = def?.permissions.find((x) => x.id === agentPermission(a, settings))
  return p?.noAsk ? t('用 {cli} 跑，执行命令前不会问你，只在信任的项目里用', { cli: def!.name }) : ''
}
