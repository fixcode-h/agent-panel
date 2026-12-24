/**
 * 真 P4 的测试总入口：在本机临时起一个真的 p4d（只听 127.0.0.1，用完停掉删掉），跑面板在 P4 项目里的单测和端到端分片。
 * 测试工具是 server/vcs/fixtures/real-p4.ts，怎么用见 docs/modules/vcs/README.md「用真的 P4 测」。
 *
 *   npm run test:p4                     # 单测 + 端到端
 *   npm run test:p4 -- --install        # 先从 Perforce 官方站点下 p4 和 p4d 到 .tmp/p4（已经有就不再下），再跑
 *   npm run test:p4 -- --install-only   # 只下，不跑
 *   npm run test:p4 -- --record         # p4 换了写法、或改了录法：重录 server/vcs/fixtures/p4-replies.json
 *
 * 没有 p4d 时直接失败，不当成通过。下载不成退出码是 3，和「测试没过」（1）分开：CI 上推送触发的那次，站点不通不判红
 * （.github/workflows/real-p4.yml）
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
/** 录下来的应答、假 p4 都照这一版抄；2024.1 也核对过，说的话一样。2026 起要先设密码，测试工具没做 */
const RELEASE = 'r25.1'
const PLATFORM = {
  'linux-x64': 'bin.linux26x86_64',
  'linux-arm64': 'bin.linux26aarch64',
  'darwin-arm64': 'bin.macosx12arm64',
  'darwin-x64': 'bin.macosx1015x86_64',
}
const NOT_INSTALLED = 3

const args = process.argv.slice(2)
const known = ['--install', '--install-only', '--record']
if (args.some((a) => !known.includes(a))) {
  console.error(`用法：npm run test:p4 -- [${known.join('] [')}]`)
  process.exit(2)
}

/** 运行页的摘要和注解：不点进日志也看得到这次到底测没测 */
function report(title, text) {
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## 真 P4 测试\n\n${title}\n\n${text}\n`)
  if (process.env.GITHUB_ACTIONS) console.log(`::warning title=${title}::${text.replaceAll('\n', '%0A')}`)
}

function install(dir) {
  if (['p4', 'p4d'].every((f) => existsSync(path.join(dir, f)))) return console.log(`已经有了：${dir}`)
  const bin = PLATFORM[`${process.platform}-${process.arch}`]
  if (!bin) throw new Error(`没有 ${process.platform}-${process.arch} 的 p4d，在 Linux / macOS / WSL 里跑`)
  const from = `https://cdist2.perforce.com/perforce/${RELEASE}/${bin}`
  const tmp = `${dir.replace(/\/$/, '')}.part`
  rmSync(tmp, { recursive: true, force: true })
  mkdirSync(tmp, { recursive: true })
  // curl 认本机的代理和证书设置，Node 的 fetch 不认
  const get = (f) => {
    const to = path.join(tmp, f)
    const r = spawnSync(
      'curl',
      ['-fsSL', '--retry', '3', '--connect-timeout', '20', '--max-time', '300', '-o', to, `${from}/${f}`],
      {
        encoding: 'utf8',
      },
    )
    if (r.status !== 0) throw new Error(`${from}/${f} 下载失败：${r.error?.message ?? r.stderr.trim()}`)
    return to
  }
  const sums = readFileSync(get('SHA256SUMS'), 'utf8')
  for (const f of ['p4', 'p4d']) {
    console.log(`下载 ${from}/${f}`)
    const file = get(f)
    const want = new RegExp(`^([0-9a-f]{64}) [ *]${f}$`, 'm').exec(sums)?.[1]
    const got = createHash('sha256').update(readFileSync(file)).digest('hex')
    if (!want || got !== want) throw new Error(`${f} 和站点的 SHA256SUMS 对不上（${got}）`)
    chmodSync(file, 0o755)
  }
  rmSync(dir, { recursive: true, force: true })
  renameSync(tmp, dir)
}

const kit = path.join(root, 'server/vcs/fixtures/real-p4.ts')
if (args.some((a) => a.startsWith('--install'))) {
  try {
    install(path.join(root, '.tmp/p4'))
  } catch (e) {
    console.error(e.message)
    report('真 P4 上的行为这次没有测', `没装上 p4d：${e.message}`)
    process.exit(NOT_INSTALLED)
  }
  if (args.includes('--install-only')) process.exit(0)
}
const { noP4, p4Version } = await import(kit)
if (noP4) {
  console.error(noP4)
  report('真 P4 上的行为这次没有测', noP4)
  process.exit(NOT_INSTALLED)
}

if (args.includes('--record')) {
  const { recordP4 } = await import(path.join(root, 'server/vcs/fixtures/record-p4.ts'))
  const file = path.join(root, 'server/vcs/fixtures/p4-replies.json')
  writeFileSync(file, JSON.stringify(await recordP4(), null, 2))
  const fmt = ['node_modules/prettier/bin/prettier.cjs', '--write', '--config', 'config/.prettierrc.json', file]
  spawnSync(process.execPath, fmt, { cwd: root })
  console.log(`录好了：${path.relative(root, file)}。git diff 看哪几条变了，对面板有没有影响`)
  process.exit(0)
}

const node = (what, list) => {
  console.log(`\n── ${what} ──`)
  const r = spawnSync(process.execPath, list, { cwd: root, stdio: 'inherit' })
  return { what, ok: r.status === 0 }
}
const tests = [
  ...['server/vcs/real-p4.test.ts', 'server/vcs/fake-p4.test.ts'],
  ...['server/turn/keep/keep-p4.test.ts', 'server/turn/keep/since-p4.test.ts', 'server/exec/review-kept.test.ts'],
  ...['server/project-data/team-files-p4.test.ts', 'server/external/hook/hook-p4.test.ts'],
  'server/mounts/project-guide-p4.test.ts',
]
const done = [
  node('单测', ['node_modules/tsx/dist/cli.mjs', '--test', '--test-reporter=spec', ...tests]),
  node('端到端', ['scripts/e2e.mjs', '21-p4', '22-p4-turns', '23-p4-review', '25-outside-guards']),
]
const bad = done.filter((x) => !x.ok).map((x) => x.what)
const text = `${done.map((x) => `${x.what}：${x.ok ? '通过' : '没过'}`).join('；')}（p4d ${p4Version}）`
console.log(`\n${text}`)
// 真的过了，但只读文件那一半等于没测：2026-12-23 本机全绿、CI 上 cherry-pick 才写不进只读的副本。放在最后说，前面输出太长看不到
if (process.getuid?.() === 0)
  console.warn(
    '这次是 root 跑的：只读文件拦不住写入，P4 没签出的文件「写不动」的问题测不出来。换个普通用户再跑一遍（做法见 docs/modules/vcs/README.md）',
  )
if (bad.length) report('真 P4 上有测试没过', `${text}。看这一步的日志；本机复现：npm run test:p4 -- --install`)
else if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## 真 P4 测试\n\n${text}\n`)
process.exitCode = bad.length ? 1 : 0
