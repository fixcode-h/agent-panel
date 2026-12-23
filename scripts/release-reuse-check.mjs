#!/usr/bin/env node
/**
 * 出包前看能不能直接用 dev 那次检查的结果，不把同样的代码再检查一遍。
 *
 * 为什么：合主干走 dev → main 的普通合并，合并提交的内容和 dev 最新提交一字不差，
 * 而那个提交推到 dev 时已经完整检查过。以前合进 main 又整套再跑一遍，每发一版白等 5 分钟。
 *
 * 只有三条都成立才用旧结果，其他情况（查不到、接口出错、主干上另有改动、检查没过）一律照常全跑：
 * 1. 这次是合并提交，而且合并后的内容（git tree）和被合进来的那个提交完全一样；
 * 2. 那个提交有一次「推送到 dev」触发的「检查」；
 * 3. 那次检查的最终结论是通过（重跑过的按最后一次算）。
 *
 * 托盘程序（AgentPanel.exe）要从检查那边拿：dev 那次编过就用它的产物，没编过（那次没改到相关文件）只补跑托盘这一步。
 *
 * 用法：node scripts/release-reuse-check.mjs   （release.yml 调用；结果写进 GITHUB_OUTPUT）
 *   reuse=true|false    能不能跳过检查
 *   tray_run=<运行编号>  可以直接下载托盘产物的那次运行；空 = 要自己编
 */
import { spawnSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const NO = (why) => ({ reuse: false, trayRun: '', why })

const defaultExec = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })

/** 跑一条命令拿标准输出；失败返回 null（调用方按「不能用旧结果」处理，不让出包因此失败） */
function run(exec, cmd, args) {
  const r = exec(cmd, args)
  return r?.status === 0 ? String(r.stdout ?? '').trim() : null
}

function ghJson(exec, url) {
  const out = run(exec, 'gh', ['api', url])
  if (out === null) return null
  try {
    return JSON.parse(out)
  } catch {
    return null
  }
}

export function findReusableCheck({ repo, exec = defaultExec, workflow = 'ci.yml', branch = 'dev' }) {
  // rev-list --parents：自己 + 各个父提交，合并提交才有第三个
  const line = run(exec, 'git', ['rev-list', '--parents', '-n', '1', 'HEAD'])
  if (!line) return NO('读不到当前提交')
  const [head, , merged, ...more] = line.split(/\s+/)
  if (!merged || more.length) return NO('不是普通的合并提交')

  const tree = run(exec, 'git', ['rev-parse', `${head}^{tree}`])
  const mergedTree = run(exec, 'git', ['rev-parse', `${merged}^{tree}`])
  if (!tree || tree !== mergedTree) return NO('合并后的内容和合进来的提交不一样（主干上另有改动）')

  const list = ghJson(
    exec,
    `repos/${repo}/actions/workflows/${workflow}/runs?head_sha=${merged}&event=push&branch=${branch}&per_page=20`,
  )
  const passed = (list?.workflow_runs ?? []).find(
    // 接口的筛选条件万一没生效，这里再核一遍，不能拿别的提交的结果放行
    (r) => r.head_sha === merged && r.event === 'push' && r.head_branch === branch && r.conclusion === 'success',
  )
  if (!passed) return NO(`${merged.slice(0, 8)} 在 ${branch} 上没有通过的检查`)

  const files = ghJson(exec, `repos/${repo}/actions/runs/${passed.id}/artifacts?per_page=100`)
  const tray = (files?.artifacts ?? []).some((a) => a.name === 'tray' && !a.expired)
  return {
    reuse: true,
    trayRun: tray ? String(passed.id) : '',
    why:
      `内容和 ${merged.slice(0, 8)} 一样，它推到 ${branch} 时检查已经通过（运行 ${passed.id}）；` +
      (tray ? '托盘程序也用那次编好的' : '那次没编托盘程序，只补编这一步'),
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const repo = process.env.GITHUB_REPOSITORY
  // 手动运行就是想完整来一遍，不省
  const r =
    process.env.GITHUB_EVENT_NAME !== 'push'
      ? NO('不是推送触发的，完整检查一遍')
      : !repo
        ? NO('没有 GITHUB_REPOSITORY')
        : findReusableCheck({ repo })
  console.log(`${r.reuse ? '跳过检查' : '照常检查'}：${r.why}`)
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `reuse=${r.reuse}\ntray_run=${r.trayRun}\n`)
}
