/** 选了某个模型 / Agent，这台机器上现在跑不跑得起来：选择器、角色页、工作流的「就绪」都看这一处 */
import { getCli } from '@shared/clis'
import { t } from '@shared/i18n'
import { cliMissingText, problemText } from '@shared/providers/problem'
import type { RunProblem, RunSource } from '@shared/providers/route'
import type { CliStatus, Settings } from '@shared/schema'
import { agentRun, type AgentRun } from '@shared/settings'

/** 这个 Agent 现在能不能用；没检测过的当作能用，不吓人 */
export function usableCli(clis: CliStatus[], id: string): 'ok' | 'off' | 'missing' {
  const st = clis.find((c) => c.id === id)
  if (!st) return 'ok'
  return !st.enabled ? 'off' : st.installed ? 'ok' : 'missing'
}

export interface RunIssue {
  /** bad：选不了，跑不起来；warn：选得了，但这台机器上现在跑不起来 */
  tone: 'bad' | 'warn'
  /** 列表右边的几个字 */
  short: string
  text: string
  /** 没装、停用的是哪个 Agent：旁边给「去看看」 */
  cli?: string
}

const SHORT: Record<RunProblem['kind'], () => string> = {
  'provider-gone': () => t('供应商已删除'),
  'model-gone': () => t('模型已去掉'),
  'cli-mismatch': () => t('用不了这家'),
  'no-cli': () => t('没有能跑它的 Agent'),
}

/** 选不了的几个字：占着「是哪家」的位置写，不写的话会显示成账号的 Agent 名，看着像还能用 */
export const problemShort = (p: RunProblem) => SHORT[p.kind]()

/** 这样选能不能跑起来；没问题时为空 */
export const runIssue = (source: RunSource, settings: Settings, clis: CliStatus[]) =>
  issueOf(agentRun({ model: '', ...source }, settings), settings, clis)

/** 同上，已经算好这一次用谁跑的（对话里还要算角色和临时改道） */
export function issueOf(run: AgentRun, settings: Settings, clis: CliStatus[]): RunIssue | undefined {
  if (run.problem) return { tone: 'bad', short: problemShort(run.problem), text: problemText(run.problem, settings) }
  const state = usableCli(clis, run.cli)
  if (state === 'ok') return undefined
  const name = getCli(run.cli)?.name ?? run.cli
  const ready = clis.filter((c) => c.enabled && c.installed).map((c) => c.id)
  return {
    tone: 'warn',
    short: state === 'off' ? t('{cli} 停用了', { cli: name }) : t('没装 {cli}', { cli: name }),
    text: cliMissingText({ cli: run.cli, api: run.api, model: run.model }, settings, state, ready),
    cli: run.cli,
  }
}
