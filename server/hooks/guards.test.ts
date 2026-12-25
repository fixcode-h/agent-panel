/**
 * 第四期的内置守卫（ADR 0049）：每个守卫只看工具、命令、路径和任务 / 项目的状态，拦住时说清原因。运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

const data = mkdtempSync(path.join(tmpdir(), 'agent-panel-guards-'))
process.env.AGENT_PANEL_DATA = data

const {
  bugDeny,
  longDeny,
  pushDeny,
  searchHidErrors,
  searchSpecDeny,
  secretDeny,
  testScopeDeny,
  ueAutomationDeny,
  worktreeDeny,
} = await import('./guards.ts')
const { dangerDeny } = await import('./guards-danger.ts')
const { BG_LOG_DIR } = await import('../store.ts')
type Ctx = import('./guards.ts').GuardCtx

const proj = path.join(tmpdir(), 'proj-x')
const ctx = (
  over: Omit<Partial<Ctx>, 'task' | 'project'> & {
    task?: Partial<Ctx['task']>
    project?: Partial<NonNullable<Ctx['project']>>
  } = {},
): Ctx => ({
  cwd: proj,
  helper: false,
  canBackground: true,
  list: () => [],
  ...over,
  task: { id: 't', parentTaskId: '', projectId: 'p1', testSteps: [], worktree: null, ...over.task } as Ctx['task'],
  project: { path: proj, gitPolicy: 'ask', testSteps: [], ...over.project } as NonNullable<Ctx['project']>,
})
const sh = (command: string) => ({
  tool: { kind: 'shell' as const, name: 'Bash', input: { command }, path: '', paths: [] },
})
const edit = (file: string, content = 'x') => ({
  tool: { kind: 'edit' as const, name: 'Write', input: { file_path: file, content }, path: file, paths: [file] },
})

test('推送授权：没授权先 ask_push，拒绝过、项目不推送、子对话都拒绝；同意过或项目允许就放行', () => {
  assert.match(pushDeny(ctx(), sh('git push origin dev')), /ask_push/)
  assert.match(pushDeny(ctx(), sh('cd /p && git -C /p push')), /ask_push/, '前面有 cd、带 -C 也认得')
  assert.match(
    pushDeny(ctx({ task: { grants: { rules: [{ rule: 'push:remote', at: '', denied: true }] } } }), sh('git push')),
    /拒绝过/,
  )
  assert.match(pushDeny(ctx({ project: { gitPolicy: 'deny' } }), sh('gh pr merge 3 --merge')), /不推送/)
  assert.match(pushDeny(ctx({ task: { parentTaskId: 'par' } }), sh('git push')), /父对话做/)
  assert.equal(pushDeny(ctx({ task: { grants: { rules: [{ rule: 'push:remote', at: '' }] } } }), sh('git push')), '')
  assert.equal(pushDeny(ctx({ project: { gitPolicy: 'allow' } }), sh('git push')), '')
  assert.equal(pushDeny(ctx(), sh('git pull && git status')), '', '不是推送不管')
})

test('Bug 先诊断：没诊断、等确认、被提意见时不改文件；确认后只改方案里的文件', () => {
  const diag = (status: string) =>
    ({ task: { bug: { kind: 'report', diagnoses: [{ version: 1, status, files: ['src/a.ts'] }] } } }) as never
  assert.match(
    bugDeny(ctx({ task: { bug: { kind: 'report' } } }), edit(path.join(proj, 'src/a.ts'))),
    /submit_diagnosis/,
  )
  assert.match(bugDeny(ctx(diag('pending')), edit(path.join(proj, 'src/a.ts'))), /等用户确认/)
  assert.match(bugDeny(ctx(diag('questioned')), edit(path.join(proj, 'src/a.ts'))), /提了意见/)
  // 子对话就是为这个 Bug 开的：不修了以后也不改文件
  const kidCancelled = {
    task: { bug: { kind: 'report', diagnoses: [{ version: 1, status: 'cancelled', files: [] }] }, parentTaskId: 'par' },
  } as never
  assert.match(bugDeny(ctx(kidCancelled), edit(path.join(proj, 'src/a.ts'))), /第 1 版点了「不修了」.*不改文件/)
  // 不修了之后用户在子对话里又让它接着查（用户 2026-11-15 报）：说法换成重新交报告，不再说报告已关闭
  const kidReopened = {
    task: {
      bug: {
        kind: 'report',
        diagnoses: [{ version: 1, status: 'cancelled', files: [], decidedAt: '2026-11-15T00:00:00Z' }],
      },
      parentTaskId: 'par',
      messages: [{ id: 'u1', role: 'user', text: '继续', at: '2026-11-15T00:01:00Z' }],
    },
  } as never
  assert.match(bugDeny(ctx(kidReopened), edit(path.join(proj, 'src/a.ts'))), /接着做.*submit_diagnosis/)
  // 普通对话里就地查的 Bug（分析稿 B10）：不修了、日志也删完了，对话照常用，不再拦
  assert.equal(bugDeny(ctx(diag('cancelled')), edit(path.join(proj, 'src/a.ts'))), '')
  assert.equal(bugDeny(ctx(diag('approved')), edit(path.join(proj, 'src/a.ts'))), '')
  assert.match(bugDeny(ctx(diag('approved')), edit(path.join(proj, 'src/b.ts'))), /不在用户同意的范围/)
  assert.equal(
    bugDeny(ctx(diag('approved')), edit(path.join(data, 'tasks/files/t/tmp/build_editor.bat'))),
    '',
    '面板给的临时目录不按方案拦',
  )
  assert.equal(bugDeny(ctx(), edit(path.join(proj, 'src/b.ts'))), '', '不是 Bug 不管')
  // 插件的改文件类工具算不出要改哪些文件（没有路径）：方案没确认前照样拦，确认后放行
  const noPath = { tool: { kind: 'edit', name: 'ue · write_asset', input: {}, path: '', paths: [] } } as never
  assert.match(bugDeny(ctx(diag('pending')), noPath), /等用户确认/)
  assert.equal(bugDeny(ctx(diag('approved')), noPath), '')
  // 按阶段（用户 2026-11-05 定的）：同意了根因还不能改，确认了方案放行方案里的文件和论证时加过日志的文件
  const list = (...ds: object[]) => ({ task: { bug: { kind: 'report', diagnoses: ds } } }) as never
  const ev = { version: 1, phase: 'evidence', status: 'answered', files: ['src/log.ts'], logPlan: [] }
  const cause = { version: 2, phase: 'cause', status: 'approved', files: [], logPlan: [] }
  const plan = { version: 3, phase: 'plan', status: 'approved', files: ['src/a.ts'], logPlan: [] }
  assert.match(bugDeny(ctx(list(ev)), edit(path.join(proj, 'src/log.ts'))), /先分析/)
  assert.match(bugDeny(ctx(list(ev, cause)), edit(path.join(proj, 'src/a.ts'))), /先交 phase: plan/)
  assert.equal(bugDeny(ctx(list(ev, cause, plan)), edit(path.join(proj, 'src/log.ts'))), '', '删临时日志')
  assert.match(bugDeny(ctx(list(ev, cause, plan)), edit(path.join(proj, 'src/b.ts'))), /不在用户同意的范围/)
})

test('危险命令：递归删根、家、项目，原分支上清工作区，强推、删主干都拦；普通删除和独立分支里的 reset 放行', () => {
  for (const c of [
    'rm -rf /',
    'rm -rf ~',
    `rm -fr ${homedir()}`,
    `rm -rf ${proj}`,
    'cd x && rm -rf .',
    'sudo rm -r /*',
    // 藏在引号里交给别的程序跑的也看得到（切段按引号切以后，守卫两种切法的段都看）
    'find . -name x -exec sh -c "echo hi; rm -rf ~" \\;',
    'ssh build "cd /srv && git push --force origin main"',
  ])
    assert.ok(dangerDeny(ctx(), sh(c)), c)
  for (const c of ['git reset --hard HEAD', 'git clean -fd', 'git checkout -- .', 'git restore .'])
    assert.ok(dangerDeny(ctx(), sh(c)), c)
  // `cd x; 删 *`：换目录可能没成功，照样拦，但要说清是哪种情况、怎么写才行
  assert.match(dangerDeny(ctx(), sh('cd dist; rm -rf *')), /换目录没成功时会递归删除整个项目.*把目录写进要删的路径/)
  assert.doesNotMatch(dangerDeny(ctx(), sh('cd ..; rm -rf *')), /没成功/)
  // 目录确实在、cd 一定跑到了，就换得成：PowerShell 5 没有 &&，只能这么写
  mkdirSync(path.join(data, 'p', 'Saved'), { recursive: true })
  const here = ctx({ cwd: path.join(data, 'p'), project: { path: path.join(data, 'p') } })
  for (const c of ['cd Saved; Remove-Item * -Recurse', 'cd Saved\nrm -rf *', 'Set-Location Saved; if ($?) { rm -r * }'])
    assert.equal(dangerDeny(here, sh(c)), '', c)
  for (const c of [
    'cd None; rm -rf *',
    'cd Saved & rm -rf *',
    'cd Saved || rm -rf *',
    'cd Saved; cd ..; rm -rf *',
    'if cd None; then ls; fi; rm -rf *',
    'test -d x && cd Saved; rm -rf *',
    'cmd /c "cd Saved"; rm -rf *',
  ])
    assert.ok(dangerDeny(here, sh(c)), c)
  assert.ok(dangerDeny(ctx(), sh('git push --force origin dev')))
  assert.ok(dangerDeny(ctx(), sh('git branch -D main')))
  for (const c of [
    'rm -rf dist node_modules',
    'rm a.txt',
    'git checkout -- src/a.ts',
    'git branch -D old',
    'git push',
    'git clean -fd .cache',
  ])
    assert.equal(dangerDeny(ctx(), sh(c)), '', c)
  const wt = ctx({ task: { parentTaskId: 'par', worktree: { path: proj, state: 'active' } as never } })
  assert.equal(dangerDeny(wt, sh('git reset --hard HEAD')), '', '子对话自己的分支里放行')
  assert.ok(
    dangerDeny(ctx({ list: () => ['docker system prune'] }), sh('cd web && (docker system prune -a)')),
    '设置里加的也拦',
  )
  // 数据目录里属于这个对话自己的地方：对话目录下的临时目录、数据目录里的独立分支目录，里面的东西可以删
  const own = path.join(data, 'tasks', 'files', 't')
  assert.equal(dangerDeny(ctx(), sh(`rm -rf ${own}/tmp/probe`)), '', '对话目录里自己的临时目录')
  assert.ok(dangerDeny(ctx(), sh(`rm -rf ${own}`)), '对话目录本身照样拦')
  assert.ok(
    dangerDeny(ctx(), sh(`rm -rf ${path.join(data, 'tasks', 'files', 'other', 'tmp')}`)),
    '别的对话的目录照样拦',
  )
  const tree = path.join(data, 'worktrees', 'w1')
  assert.equal(dangerDeny(ctx({ cwd: tree }), sh('rm -rf dist')), '', '数据目录里的独立分支目录里删 dist')
  assert.ok(dangerDeny(ctx({ cwd: tree }), sh(`rm -rf ${path.join(data, 'worktrees')}`)), '分支目录的上级照样拦')
})

test('长命令转后台：开发服务器、完整测试在前台跑时拒绝；没有后台工具、普通命令放行', () => {
  assert.match(longDeny(ctx(), sh('npm run dev')), /run_background/)
  assert.match(longDeny(ctx(), sh('npx vite')), /不会自己结束/)
  assert.match(longDeny(ctx(), sh('cd web && npm run test:e2e')), /完整检查/)
  assert.equal(longDeny(ctx(), sh('npx vite build')), '')
  assert.equal(longDeny(ctx(), sh('npm run typecheck')), '')
  assert.equal(longDeny(ctx({ canBackground: false }), sh('npm run test:e2e')), '', '没有后台工具时不拦')
  assert.ok(longDeny(ctx({ list: () => ['cargo test'] }), sh('cargo test --all')), '设置里加的也算')
  assert.match(longDeny(ctx(), sh('npm run dev')), /service/, '常驻进程提示用 service')
})

test('长命令转后台：只看真正运行的程序，写文件、查文件、提交说明里出现 e2e、--watch 不拦（用户 2026-11-05 报）', () => {
  for (const cmd of [
    "cat > docs/a.md <<'EOF'\n先跑 npm run test:e2e\n再用 vite --watch\nEOF",
    "git commit -m '修复 e2e 超时'",
    'grep -rn e2e scripts',
    'cat scripts/e2e/07-local.mjs',
    'ls scripts/ui-check.mjs',
    'sed -n 1,20p docs/e2e.md',
    "@'\nnpm run test:e2e\n'@ | Set-Content a.md",
  ])
    assert.equal(longDeny(ctx(), sh(cmd)), '', cmd)
  assert.match(
    longDeny(ctx(), sh("cat > a.md <<'EOF'\nx\nEOF\nnpm run test:e2e")),
    /完整检查/,
    'heredoc 之后真跑的照样拦',
  )
  assert.match(longDeny(ctx(), sh('CI=1 npx playwright test')), /完整检查/, '前面的环境变量跳过')
  // heredoc 正文不当命令：里面写着 git push --force 不触发危险命令守卫
  assert.equal(dangerDeny(ctx(), sh("cat > notes.md <<'EOF'\n不要 git push --force\nEOF")), '')
  assert.match(dangerDeny(ctx(), sh('git push --force origin dev')), /强制推送/)
})

test('长命令转后台：项目测试步骤里要编译、跑得久的（合并时编译、超时 3 分钟以上）算长命令，小改动也跑的不算', () => {
  const step = (name: string, command: string, more: object = {}) => ({
    name,
    command,
    enabled: true,
    quick: false,
    merge: false,
    timeoutSec: 0,
    scope: 'always',
    ...more,
  })
  const c = ctx({
    project: {
      testSteps: [
        step('编译', 'make -C build all', { merge: true }),
        step('集成测试', 'npm run test:it', { timeoutSec: 600 }),
        step('类型检查', 'npm run typecheck', { merge: true, quick: true }),
        step('lint', 'npm run lint'),
      ] as never,
    },
  })
  assert.match(longDeny(c, sh('cd build && make -C build all')), /测试步骤「编译」/)
  assert.match(longDeny(c, sh('npm run test:it')), /集成测试/)
  assert.equal(longDeny(c, sh('npm run typecheck')), '', '小改动也跑的快检查放行')
  assert.equal(longDeny(c, sh('npm run lint')), '', '没说要编译、跑得久的放行')
  assert.equal(longDeny({ ...c, canBackground: false }, sh('npm run test:it')), '', '没有后台工具时不拦')
})

test('长命令转后台：UE 编译打包、整份装依赖放前台时拒绝，加一个包照常（用户 2026-11-11 要求重新规划后台命令）', () => {
  assert.match(
    longDeny(ctx(), sh('"G:/UE_5.4/Engine/Build/BatchFiles/Build.bat" MyGameEditor Win64 Development')),
    /UE 编译[\s\S]*run_background[\s\S]*编译目录占位/,
  )
  assert.match(longDeny(ctx(), sh('cmake --build build')), /编译、打包或装依赖/)
  assert.match(longDeny(ctx(), sh('cd web && npm ci')), /run_background/)
  assert.equal(longDeny(ctx(), sh('npm install lodash')), '')
  assert.equal(longDeny(ctx({ canBackground: false }), sh('npm ci')), '', '没有后台工具时不拦')
})

test('搜索规范：不合规范的搜索整条退回并给出 rg 写法，rg 也要合规范（用户 2026-11-27）', () => {
  assert.match(searchSpecDeny(ctx(), sh(`grep -rl "Win-UE5" "${proj}" --include="*.ini"`)), /改成：`rg -l/)
  assert.match(searchSpecDeny(ctx(), sh('grep -rn foo src')), /rg -n foo src/, '子目录的 grep 也退回')
  assert.match(searchSpecDeny(ctx(), sh(`rg -n foo ${path.dirname(proj)}`)), /范围太大/, '项目根的上层')
  assert.match(searchSpecDeny(ctx(), sh(`rg -n foo ${homedir()}`)), /范围太大/, '用户目录')
  assert.match(searchSpecDeny(ctx(), sh('rg -n foo .')), /项目根搜没写文件类型/)
  assert.match(searchSpecDeny(ctx(), sh('cd src && rg -ri foo')), /-r/)
  assert.match(searchSpecDeny(ctx(), sh('find . -type f | xargs grep -l foo')), /find/)
  for (const cmd of ['rg -n foo src', "rg -n foo . -g '*.lua'", 'ls src', 'git log --oneline | grep fix', 'npm ci'])
    assert.equal(searchSpecDeny(ctx(), sh(cmd)), '', cmd)
  // 只差 2>/dev/null 的放行、事后提醒；还差别的照旧退回，这一处也一起指出
  assert.equal(searchSpecDeny(ctx(), sh('rg -n foo src 2>/dev/null')), '')
  assert.equal(searchHidErrors(ctx(), sh('rg -n foo src 2>/dev/null')), true)
  assert.match(searchSpecDeny(ctx(), sh('grep -rn foo src 2>/dev/null')), /只用 rg[\s\S]*吞掉/)
  assert.equal(searchHidErrors(ctx(), sh('grep -rn foo src 2>/dev/null')), false, '会退回的不提醒')
  assert.equal(searchHidErrors(ctx(), sh('ls src 2>/dev/null')), false, '不是搜索的不管')
  // 长命令守卫不再管搜索
  assert.equal(longDeny(ctx(), sh('grep -rn foo .')), '')
  // 面板交给 Agent 搜的后台日志不按面板数据目录拦，接在管道后面的 rg 读的是前一段的输出，不算从项目根搜
  const log = path.join(BG_LOG_DIR, 't1', 'a.log')
  assert.equal(searchSpecDeny(ctx(), sh(`rg -n "Foo\\.cpp" "${log}" | rg -i "warning|error" | head -20`)), '')
})

test('测试步骤归属：独立分支里的子对话跑「合回后由父对话跑」的步骤时拒绝，共用目录照常', () => {
  const steps = [{ name: '全量单测', command: 'npm run test:unit', scope: 'parent', enabled: true }] as never
  const wt = { parentTaskId: 'par', worktree: { path: proj, state: 'active' } as never }
  assert.match(testScopeDeny(ctx({ task: wt, project: { testSteps: steps } }), sh('npm  run test:unit')), /全量单测/)
  assert.equal(
    testScopeDeny(ctx({ task: { parentTaskId: 'par' }, project: { testSteps: steps } }), sh('npm run test:unit')),
    '',
  )
  assert.equal(testScopeDeny(ctx({ task: wt, project: { testSteps: steps } }), sh('npm run typecheck')), '')
})

test('凭据守卫：往项目文件、重定向里写像真实密钥的内容拒绝；.env 和占位符放行', () => {
  const key = 'sk-' + 'a'.repeat(30) // secret-check-ok: 测试用的假密钥
  assert.match(secretDeny(ctx(), edit(path.join(proj, 'src/config.ts'), `const k = '${key}'`)), /环境变量/)
  assert.ok(secretDeny(ctx(), sh(`echo ${key} > key.txt`)))
  assert.equal(secretDeny(ctx(), edit(path.join(proj, '.env'), `KEY=${key}`)), '')
  assert.equal(secretDeny(ctx(), edit(path.join(proj, 'src/config.ts'), "const k = 'your-api-key'")), '')
  assert.equal(secretDeny(ctx(), sh(`curl -H "x: ${key}"`)), '', '不往文件里写的命令不管')
})

test('独立分支越界：子对话改分支目录以外的文件拒绝；自己目录、临时目录、不在独立分支的放行', () => {
  const wtDir = path.join(tmpdir(), 'wt-1')
  const wt = ctx({ cwd: wtDir, task: { parentTaskId: 'par', worktree: { path: wtDir, state: 'active' } as never } })
  assert.match(worktreeDeny(wt, edit(path.join(proj, 'src/a.ts'))), /独立分支目录/)
  assert.equal(worktreeDeny(wt, edit('src/a.ts')), '')
  assert.equal(worktreeDeny(wt, edit(path.join(tmpdir(), 'x.txt'))), '')
  assert.equal(worktreeDeny(ctx(), edit(path.join(proj, 'src/a.ts'))), '')
})

test('这一轮中途开了独立分支：还在原目录里跑时改文件、跑命令都拦下，只让它结束（实跑 2026-11-22）', () => {
  const wtDir = path.join(tmpdir(), 'wt-2')
  const worktree = { path: wtDir, branch: 'agent-panel/x', state: 'active' } as never
  // 父对话、子对话都一样：CLI 的目录还是原目录
  for (const parentTaskId of ['', 'par']) {
    const c = ctx({ cwd: proj, task: { parentTaskId, worktree } })
    assert.match(worktreeDeny(c, edit(path.join(wtDir, 'src/a.ts'))), /结束这一轮/)
    assert.match(worktreeDeny(c, sh(`cd ${wtDir} && node --test`)), /结束这一轮/)
  }
  // 下一轮已经在分支目录里跑：照常
  const next = ctx({ cwd: wtDir, task: { parentTaskId: 'par', worktree } })
  assert.equal(worktreeDeny(next, edit('src/a.ts')), '')
  assert.equal(worktreeDeny(next, sh('node --test')), '')
})

test('取消后删临时日志：不许整文件还原，一处一处删', () => {
  const task = {
    bug: {
      kind: 'report',
      diagnoses: [
        {
          version: 1,
          phase: 'evidence',
          status: 'cancelled',
          cleanup: {
            state: 'running',
            found: [{ file: 'src/a.ts', line: 1, text: '[排查-x]' }],
            drop: [],
            revertFix: false,
            failed: [],
            kept: [],
            pre: {},
            at: '',
          },
        },
      ],
    },
  } as unknown as Partial<Ctx['task']>
  assert.match(bugDeny(ctx({ task }), sh('git checkout -- src/a.ts')), /一处一处删/)
  assert.match(bugDeny(ctx({ task }), sh('git restore src/a.ts')), /一处一处删/)
  assert.match(bugDeny(ctx({ task }), sh('p4 revert src/a.ts')), /一处一处删/)
  assert.match(bugDeny(ctx({ task }), sh('for f in a b; do p4 -c ws revert "$f"; done')), /一处一处删/)
  assert.match(bugDeny(ctx({ task }), sh('git checkout src/a.ts')), /一处一处删/, '不写 -- 也是还原文件')
  assert.equal(bugDeny(ctx({ task }), sh('git checkout dev && git restore --staged src/a.ts')), '', '没动文件内容')
  assert.doesNotMatch(bugDeny(ctx({ task }), sh('git status')), /一处一处删/)
})

test('长命令转后台：这个项目里实测跑过一分钟以上的命令，下次放前台时拒绝（后台命令重新设计 2026-11-12）', () => {
  const slow = (seg: string) =>
    seg.startsWith('npm run build')
      ? ({ where: 'panel', by: 'learned', why: 'slow', ms: 95_000 } as const)
      : seg.startsWith('npm test')
        ? ({ where: 'fg', by: 'pin' } as const)
        : seg.startsWith('make docs')
          ? ({ where: 'panel', by: 'pin' } as const)
          : undefined
  assert.match(
    longDeny({ ...ctx(), commandRule: slow }, sh('cd web && npm run build')),
    /跑过 1m 35s[\s\S]*run_background/,
  )
  assert.equal(longDeny({ ...ctx(), commandRule: slow }, sh('npm run lint')), '')
  assert.equal(longDeny({ ...ctx(), commandRule: slow }, sh('cat package.json')), '', '快命令不看规则')
  // 用户在项目设置里定的优先：定了前台的整套测试不拦，定了面板跑的没跑过也拦
  assert.match(longDeny(ctx(), sh('npm test')), /run_background/)
  assert.equal(longDeny({ ...ctx(), commandRule: slow }, sh('npm test')), '')
  assert.match(longDeny({ ...ctx(), commandRule: slow }, sh('make docs')), /项目设置里定了交给面板跑/)
})

test('输出很长的命令：整段进上下文才转给面板，自己过滤过、写进文件的照跑（用户 2026-12-25 的真实对话）', () => {
  const noisy = (seg: string) =>
    seg.startsWith('npm run lint') ? ({ where: 'panel', by: 'learned', why: 'noisy' } as const) : undefined
  const deny = (cmd: string) => longDeny({ ...ctx(), commandRule: noisy }, sh(cmd))
  assert.match(deny('npm run lint 2>&1'), /输出很长[\s\S]*run_background/)
  assert.equal(deny('npm run lint 2>&1 | rg -n "error" | head -20'), '')
  assert.equal(deny('npm run lint | Select-Object -Last 40'), '')
  assert.equal(deny('npm run lint > .tmp/lint.txt 2>&1'), '')
  // 慢的照拦：过滤掉输出也一样要等
  const slow = () => ({ where: 'panel', by: 'learned', why: 'slow', ms: 95_000 }) as const
  assert.match(longDeny({ ...ctx(), commandRule: slow }, sh('npm run lint | head -20')), /跑过/)
})

test('UE 自动化测试守卫：Automation RunTests / Gauntlet 一律拦，项目测试步骤里配了也拦；编译和别的编辑器命令放行', () => {
  const user =
    '"G:/UE_5.4/Engine/Binaries/Win64/UnrealEditor-Cmd.exe" G:/P/SPGame.uproject -ExecCmds="Automation RunTests SPGame;Quit" -unattended -nop4 -nosplash -nullrhi -testexit="Automation Test Queue Empty" -log'
  assert.match(ueAutomationDeny(ctx(), sh(user)), /GameTest/)
  assert.match(ueAutomationDeny(ctx(), sh(`& ${user}`)), /自动化测试/, 'PowerShell 的 & 调用')
  assert.ok(ueAutomationDeny(ctx(), sh('UnrealEditor-Cmd G.uproject -run=Automation -filter=Smoke')))
  assert.ok(ueAutomationDeny(ctx(), sh('RunUAT.bat RunUnreal -project=G.uproject -test=MyTest')))
  const steps = [{ name: '自动化测试', command: user, enabled: true, scope: 'always' }] as never
  assert.ok(ueAutomationDeny(ctx({ project: { testSteps: steps } }), sh(user)), '配进测试步骤也拦（用户要跑走放行卡）')
  for (const ok of [
    'Build.bat SPGameEditor Win64 Development -Project=G:/P/SPGame.uproject -WaitMutex',
    'UnrealEditor-Cmd.exe G.uproject -run=CompileAllBlueprints -nullrhi',
    'rg -n "Automation RunTests" Source',
    'git commit -m "去掉 Automation RunTests"',
  ])
    assert.equal(ueAutomationDeny(ctx(), sh(ok)), '', ok)
})
