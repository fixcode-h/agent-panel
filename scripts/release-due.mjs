#!/usr/bin/env node
/**
 * 这次触发要不要出包。release.yml 第一步调用。
 *
 * 为什么：以前每次合并主干都出一版，2026-12-10 到 12-23 发了 58 个正式版，中位间隔 32 分钟，
 * 每版用不了多久就换掉，看不出哪次改动有效；约 12 版是在修前两周刚上的功能。
 * 用户 2026-12-23 定：攒成每天一次，另留「立即发」。
 *
 * - 定时（每天早上一次，后面有两个备用的点）：主干上有上一版没带上的提交才出；这天早上已经出过就跳过。
 * - 合并到主干：默认不出，攒到第二天早上；合并说明里带 [立即发] 才马上出。
 *   早上那次整个没跑时，跟着当天的合并补出来：GitHub 的定时会晚到，忙的时候会直接丢掉，
 *   刚定下来的第二天（2026-12-24）就一次都没触发，只靠定时，前一天的改动会一直出不来。
 * - 在 Actions 页手动运行「出包」：马上出。
 *
 * 用法（结果写进 GITHUB_OUTPUT：due=true|false）：
 *   node scripts/release-due.mjs            第一步：这次要不要出
 *   node scripts/release-due.mjs --again    排到出包以后再核对一次：等检查、排队的时候，别的那次可能已经把这个提交发出去了
 */
import { spawnSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** 写在合并说明里，合完马上出包 */
export const NOW_MARK = '[立即发]'

/** 早上那次的时间：北京 7:37 就是 UTC 前一天 23:37，和 release.yml 的 cron 一致 */
const SLOT_UTC = [23, 37]
/** 过点这么久还没出才算漏了：定时常常晚到，两个备用的点也在这之前 */
const LATE_MS = 90 * 60_000

/** 最近一个已经到了的 7:37 */
export function lastSlot(now) {
  const d = new Date(now)
  const at = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), ...SLOT_UTC)
  return at <= now ? at : at - 24 * 60 * 60_000
}

const git = (dir, args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' })

/** released 这个提交里有没有 commit：查不出来（浅克隆、提交不在本地）返回 undefined */
export function contains(dir, released, commit) {
  if (!released || !commit) return undefined
  const { status } = git(dir, ['merge-base', '--is-ancestor', commit, released])
  return status === 0 ? true : status === 1 ? false : undefined
}

/**
 * 早上那一刻已经在主干上的提交，上一版有没有落下的。沿着主干自己的提交往回找那一刻主干停在哪：
 * 只看「这次合并之前的主干」的话，过点以后又合过一次就看不出来了；dev 上提交得早、过点以后才合进来的不算
 */
export function owedAt(dir, { head, released, slot }) {
  const until = `--until=${new Date(slot).toISOString()}`
  const then = git(dir, ['rev-list', '-1', '--first-parent', until, head]).stdout?.trim()
  const has = contains(dir, released, then)
  return has === undefined ? undefined : !has
}

const yes = (why) => ({ due: true, why })
const no = (why) => ({ due: false, why })

/**
 * released、publishedAt 是最新正式版指向的提交和发布时间；owed 见 owedAt。
 * 查不到传空：定时那次宁可多出一版，不能因为接口出错一直不发；合并那次查不到就照常攒着
 */
export function releaseDue(x) {
  const { event, head, message = '', released = '', publishedAt = '', owed, now = Date.now() } = x
  if (event === 'push') {
    if (message.includes(NOW_MARK)) return yes(`合并说明里写了 ${NOW_MARK}`)
    if (owed && now - lastSlot(now) >= LATE_MS) return yes('早上那次没有跑，跟着这次合并补出来')
    return no(`攒到明天早上一起出；要马上出，就在 Actions 页手动运行「出包」，或在合并说明里写 ${NOW_MARK}`)
  }
  if (event === 'schedule' && released && released === head) return no('主干从上一版以来没有新提交')
  // 过点以后发出来、又落下了东西的：过点之前就开始的「立即发」，早上那次还得出
  if (event === 'schedule' && !owed && publishedAt && Date.parse(publishedAt) >= lastSlot(now))
    return no('今天早上已经出过一版')
  return yes(event === 'schedule' ? '每天一次，主干上有新提交' : '手动运行')
}

/**
 * 排到出包以后再核对：最新正式版里已经有这个提交就不再出。早上那次还在检查、备用的点又到了，两次出的是同一个提交；
 * 检查得慢的旧提交也不能盖掉后来的「立即发」。只核对这一条：排队时后来的会顶掉前面排着的「立即发」，它的提交要跟着这次出去。
 * 查不到照出；手动运行的一定出
 */
export function releaseAgain({ event, inLatest, tag = '' }) {
  if (event !== 'workflow_dispatch' && inLatest) return no(`这个提交已经在 ${tag} 里了，不用再出一版`)
  return yes('最新正式版里还没有这个提交')
}

function gh(args) {
  const r = spawnSync('gh', ['api', ...args], { encoding: 'utf8' })
  return r.status === 0 ? r.stdout.trim() : ''
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const { GITHUB_REPOSITORY: repo, GITHUB_EVENT_NAME: event, GITHUB_SHA: head, HEAD_MESSAGE: message } = process.env
  const again = process.argv.includes('--again')
  const latest = event === 'workflow_dispatch' ? '' : gh([`repos/${repo}/releases/latest`])
  const { tag_name: tag = '', published_at: publishedAt = '' } = latest ? JSON.parse(latest) : {}
  const released = tag ? gh([`repos/${repo}/commits/${tag}`, '--jq', '.sha']) : ''
  const dir = process.cwd()
  const owed = owedAt(dir, { head, released, slot: lastSlot(Date.now()) })
  const r = again
    ? releaseAgain({ event, inLatest: contains(dir, released, head), tag })
    : releaseDue({ event, head, message, released, publishedAt, owed })
  const line = `${r.due ? '出包' : '这次不出包'}：${r.why}`
  console.log(line)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, line + '\n')
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `due=${r.due}\n`)
}
