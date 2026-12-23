#!/usr/bin/env node
/**
 * 这次触发要不要出包。release.yml 第一步调用。
 *
 * 为什么：以前每次合并主干都出一版，2026-12-10 到 12-23 发了 58 个正式版，中位间隔 32 分钟，
 * 每版用不了多久就换掉，看不出哪次改动有效；约 12 版是在修前两周刚上的功能。
 * 用户 2026-12-23 定：攒成每天一次，另留「立即发」。
 *
 * - 定时（每天早上一次）：主干上有上一版没带上的提交才出，没有就跳过，不发一模一样的版本。
 * - 合并到主干：默认不出，攒到第二天早上；合并说明里带 [立即发] 才马上出。
 * - 在 Actions 页手动运行「出包」：马上出。
 *
 * 用法：node scripts/release-due.mjs   （结果写进 GITHUB_OUTPUT：due=true|false）
 */
import { spawnSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** 写在合并说明里，合完马上出包 */
export const NOW_MARK = '[立即发]'

const yes = (why) => ({ due: true, why })
const no = (why) => ({ due: false, why })

/** released 是最新正式版指向的提交；查不到传空：宁可多出一版，不能因为接口出错一直不发 */
export function releaseDue({ event, head, message = '', released = '' }) {
  if (event === 'push')
    return message.includes(NOW_MARK)
      ? yes(`合并说明里写了 ${NOW_MARK}`)
      : no(`攒到明天早上一起出；要马上出，就在 Actions 页手动运行「出包」，或在合并说明里写 ${NOW_MARK}`)
  if (event === 'schedule' && released && released === head) return no('主干从上一版以来没有新提交')
  return yes(event === 'schedule' ? '每天一次，主干上有新提交' : '手动运行')
}

function gh(args) {
  const r = spawnSync('gh', ['api', ...args], { encoding: 'utf8' })
  return r.status === 0 ? r.stdout.trim() : ''
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const { GITHUB_REPOSITORY: repo, GITHUB_EVENT_NAME: event, GITHUB_SHA: head, HEAD_MESSAGE: message } = process.env
  const tag = event === 'schedule' ? gh([`repos/${repo}/releases/latest`, '--jq', '.tag_name']) : ''
  const released = tag ? gh([`repos/${repo}/commits/${tag}`, '--jq', '.sha']) : ''
  const r = releaseDue({ event, head, message, released })
  const line = `${r.due ? '出包' : '这次不出包'}：${r.why}`
  console.log(line)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, line + '\n')
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `due=${r.due}\n`)
}
