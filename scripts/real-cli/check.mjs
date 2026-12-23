/**
 * 真 CLI 核对的总入口：facts.mjs（面板依据的上游事实）+ system-prompt-resume.mjs（旧对话拿到新规则），
 * 都接本地假接口，不花模型费用、不登录、不读用户的配置。最后给一张表：哪条事实变了、现在什么样、面板里哪里要改。
 *
 *   npm run test:real-cli                               # 用本机装的 claude、codex（或 CLAUDE_BIN / CODEX_BIN 指定的）
 *   npm run test:real-cli -- codex                      # 只核对一个
 *   npm run test:real-cli -- --install pinned           # 装到临时目录再跑，不动本机装的；pinned 是 versions.json 里核对过的版本
 *   npm run test:real-cli -- --install latest codex     # 最新版，看上游又变了什么
 *
 * 换 versions.json 里的版本前先用 latest 跑通。CI 在 .github/workflows/real-cli.yml：改到相关代码时用 pinned，每天定时用 latest
 */
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BIN_ENV, runClean, versionOf } from './harness.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const PACKAGES = JSON.parse(readFileSync(path.join(here, 'versions.json'), 'utf8'))
const file = (name) => path.join(here, name)

const args = process.argv.slice(2)
const at = args.indexOf('--install')
const which = at < 0 ? '' : args.splice(at, 2)[1]
const asked = args.length ? args : Object.keys(PACKAGES)
const unknown = asked.filter((k) => !PACKAGES[k])
if (unknown.length || (at >= 0 && !['pinned', 'latest'].includes(which))) {
  console.error('用法：node scripts/real-cli/check.mjs [--install pinned|latest] [claude] [codex]')
  process.exit(2)
}

const tmp = mkdtempSync(path.join(tmpdir(), 'real-cli-check-'))
process.on('exit', () => rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }))
if (which) {
  const specs = asked.map((k) => `${PACKAGES[k].package}@${which === 'latest' ? 'latest' : PACKAGES[k].version}`)
  console.log(`装到临时目录：${specs.join(' ')}`)
  execFileSync('npm', ['install', '--prefix', tmp, '--no-audit', '--no-fund', ...specs], {
    stdio: 'inherit',
    shell: process.platform === 'win32',
  })
  for (const k of asked) process.env[BIN_ENV[k]] = path.join(tmp, 'node_modules/.bin', k)
}

const report = path.join(tmp, 'report.jsonl')
const lines = () =>
  existsSync(report)
    ? readFileSync(report, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l))
    : []
const add = (line) => appendFileSync(report, `${JSON.stringify(line)}\n`)

for (const cli of asked) {
  if (!versionOf(cli)) {
    add({
      cli,
      what: '找得到程序',
      level: 'fail',
      detail: '本机没装，也没指定',
      where: `加 --install pinned，或者用 ${BIN_ENV[cli]} 指定程序`,
    })
    continue
  }
  const had = lines().length
  // 一条都没核对到就挂了（起不来、第一句就没发出去）：facts.mjs 自己来不及写，这里补一条
  if (runClean(file('facts.mjs'), [cli], [cli], { REAL_CLI_REPORT: report }) && lines().length === had)
    add({
      cli,
      what: '面板带得起来、第一句发得出去',
      level: 'fail',
      detail: '没核对到任何一条就失败了，看上面的日志',
      where: `shared/clis/${cli}.json 的 args（多半是哪个参数不认了）`,
    })
  const failed = runClean(file('system-prompt-resume.mjs'), [cli], [cli])
  add({
    cli,
    what: '旧对话拿到新规则，没改时系统提示词逐字节相同',
    level: failed ? 'fail' : 'ok',
    detail: failed ? '看上面日志里断言失败的那一步' : '都对得上',
    where:
      'docs/adr/0015-builtin-roles-follow-definition.md 决策 3：CLI 定义的 systemPromptPinned、--system-prompt-snapshot',
  })
}

const LEVEL = { ok: '不变', remind: '该跟进', fail: '**变了**' }
const cell = (s) => String(s).replaceAll('|', '\\|').replaceAll('\n', '<br>')
const done = lines()
const table = [
  '| CLI | 面板依据的事实 | 结果 | 现在 | 变了改哪里 |',
  '| --- | --- | --- | --- | --- |',
  ...done.map((l) =>
    [
      '',
      `${l.cli} ${versionOf(l.cli).match(/\d[\d.]+/)?.[0] ?? ''}`,
      ...[l.what, LEVEL[l.level], l.detail, l.level === 'ok' ? '' : l.where].map(cell),
      '',
    ]
      .join(' | ')
      .trim(),
  ),
].join('\n')
const failed = done.filter((l) => l.level === 'fail')
console.log(`\n${table}\n`)
// 在 Actions 里：表格放进运行页的摘要；没过的另外挂成注解，不点进日志也看得到
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## 真 CLI 核对\n\n${table}\n`)
if (process.env.GITHUB_ACTIONS)
  for (const l of done.filter((x) => x.level !== 'ok')) {
    const text = `${l.what}。现在：${l.detail}。面板里要改：${l.where}`
    console.log(
      `::warning title=${l.cli} ${l.level === 'fail' ? '有一条事实变了' : '有一条该跟进'}::${text.replaceAll('\n', '%0A')}`,
    )
  }
console.log(failed.length ? `${failed.length} 条事实变了` : '面板依据的事实都没变')
process.exitCode = failed.length ? 1 : 0
