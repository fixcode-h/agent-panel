import { gitRun } from './git.ts'

/**
 * 评审「相对某个分支 / 提交」时从哪里比起（交接单的 base，用户发「/review 分支」）：和合并请求页一样取分叉点，
 * 对方分支后来的提交不算进这次的改动；写 HEAD 就是 HEAD，看的是还没提交的。
 * 认不出这个名字返回空：调用方要说清楚，不能悄悄换成别的范围
 */
export async function compareBase(cwd: string, base: string): Promise<string> {
  const name = base.trim()
  // 横杠开头的会被 git 当成参数
  if (!name || name.startsWith('-')) return ''
  const fork = await gitRun(cwd, ['merge-base', 'HEAD', name])
  if (fork.code === 0 && fork.stdout.trim()) return fork.stdout.trim()
  // 两边没有共同历史：直接和它比
  const own = await gitRun(cwd, ['rev-parse', '-q', '--verify', `${name}^{commit}`])
  return own.code === 0 ? own.stdout.trim() : ''
}

/**
 * 交接单写了 base 时，评审的差异从哪里比起。start：子对话开始时的提交（Task.baseRef），主对话传空。
 * 子对话派的评审收尾时要算数：起点比它开始时还晚（改动提交过了、base 写 HEAD）就从它开始时比，看的只多不少，
 * 不然评审只看到一小段，收尾门禁却当成全看过了
 */
export async function reviewFrom(cwd: string, base: string, start = ''): Promise<string> {
  const from = await compareBase(cwd, base)
  if (!from || !start || from === start) return from
  const later = await gitRun(cwd, ['merge-base', '--is-ancestor', start, from])
  return later.code === 0 ? start : from
}
