#!/usr/bin/env node
/**
 * 排到出包时核对一次：这个提交还要不要出。release.yml 拿到并发锁以后调用。
 *
 * 合并到主干就马上出一版，不攒、不定时（用户 2026-12-25）。连着合几次时每次各跑一遍，检查有快有慢：
 * 后合的先发出去了，先合的再出就会用旧内容盖掉它，所以最新正式版里已经有这个提交时不再出。
 *
 * 用法：node scripts/release-due.mjs（结果写进 GITHUB_OUTPUT：due=true|false）
 */
import { spawnSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** released 这个提交里有没有 commit：查不出来（浅克隆、提交不在本地）返回 undefined */
export function contains(dir, released, commit) {
  if (!released || !commit) return undefined
  const { status } = spawnSync('git', ['merge-base', '--is-ancestor', commit, released], { cwd: dir })
  return status === 0 ? true : status === 1 ? false : undefined
}

/** 查不到最新正式版照出：宁可多一版，不能因为接口出错一直不发；手动运行的一定出 */
export function releaseDue({ event, inLatest, tag = '' }) {
  if (event === 'workflow_dispatch') return { due: true, why: '手动运行' }
  if (inLatest) return { due: false, why: `这个提交已经在 ${tag} 里了，不用再出一版` }
  return { due: true, why: '最新正式版里还没有这个提交' }
}

function gh(args) {
  const r = spawnSync('gh', ['api', ...args], { encoding: 'utf8' })
  return r.status === 0 ? r.stdout.trim() : ''
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const { GITHUB_REPOSITORY: repo, GITHUB_EVENT_NAME: event, GITHUB_SHA: head } = process.env
  const tag = gh([`repos/${repo}/releases/latest`, '--jq', '.tag_name'])
  const released = tag ? gh([`repos/${repo}/commits/${tag}`, '--jq', '.sha']) : ''
  const r = releaseDue({ event, inLatest: contains(process.cwd(), released, head), tag })
  const line = `${r.due ? '出包' : '这次不出包'}：${r.why}`
  console.log(line)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, line + '\n')
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `due=${r.due}\n`)
}
