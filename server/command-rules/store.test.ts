/**
 * 按项目记「命令在哪跑」的规则（server/command-rules/store.ts，判定在 shared/command-rules/）。运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'agent-panel-cmd-rules-'))
const { commandVerdict, forgetCommandRule, listCommandRules, noteCommandRun, pinCommandRule, resetCommandRules } =
  await import('./store.ts')
const { timesToRules } = await import('../migrations/0020-command-times-to-rules.ts')

test('前台命令按项目学：多数时候超过一分钟或输出过长的交给面板跑，后来变快了翻回去；只记能认出是哪条命令的', () => {
  resetCommandRules()
  noteCommandRun('p1', 'cd web && npm run build', { ms: 90_000 })
  noteCommandRun('p1', 'npm run lint', { ms: 5_000 })
  noteCommandRun('p1', 'npm ci && npm run test', { ms: 200_000 })
  assert.deepEqual(commandVerdict('p1', 'npm run build -- --mode demo'), {
    where: 'panel',
    by: 'learned',
    why: 'slow',
    ms: 90_000,
  })
  assert.equal(commandVerdict('p1', 'npm run lint'), undefined)
  assert.equal(commandVerdict('p1', 'npm run test'), undefined, '两段都可能慢：分不清，不记')
  assert.equal(commandVerdict('p2', 'npm run build'), undefined, '按项目分开')
  // 偶尔快一次不翻：最近几次里还是过半慢；连着快两次才翻回前台
  noteCommandRun('p1', 'npm run build', { ms: 90_000 })
  noteCommandRun('p1', 'npm run build', { ms: 3_000 })
  assert.equal(commandVerdict('p1', 'npm run build')?.why, 'slow')
  noteCommandRun('p1', 'npm run build', { ms: 3_000 })
  assert.equal(commandVerdict('p1', 'npm run build'), undefined)
  // 跑得快但输出很长：也交给面板跑（只回提炼后的结果）
  noteCommandRun('p1', 'npm run lint', { ms: 5_000, chars: 9000 })
  noteCommandRun('p1', 'npm run lint', { ms: 5_000, chars: 9000 })
  assert.equal(commandVerdict('p1', 'npm run lint')?.why, 'noisy')
})

test('用户定的优先：固定在哪跑、取消固定、删掉；认不出名字的不收', () => {
  resetCommandRules()
  noteCommandRun('p4', 'npm run build', { ms: 90_000 })
  assert.equal(pinCommandRule('p4', 'npm run build -- --mode demo', 'fg'), true)
  assert.deepEqual(commandVerdict('p4', 'npm run build'), { where: 'fg', by: 'pin' })
  assert.equal(pinCommandRule('p4', 'make docs', 'panel'), true, '没跑过的也能先定')
  assert.equal(pinCommandRule('p4', 'cat package.json', 'panel'), false, '几秒就跑完的快命令没有名字')
  assert.deepEqual(
    listCommandRules('p4').map((r) => [r.key, r.pin ?? '', r.where, r.by, r.runs]),
    [
      ['npm run build', 'fg', 'fg', 'pin', 1],
      ['make docs', 'panel', 'panel', 'pin', 0],
    ],
  )
  // 取消固定：回到学到的结论；没记过用时的整条没了
  pinCommandRule('p4', 'npm run build', '')
  pinCommandRule('p4', 'make docs', '')
  assert.deepEqual(
    listCommandRules('p4').map((r) => [r.key, r.where, r.by, r.why]),
    [['npm run build', 'panel', 'learned', 'slow']],
  )
  forgetCommandRule('p4', 'npm run build')
  assert.deepEqual(listCommandRules('p4'), [])
})

test('跨行的引号内容、子 shell 的括号不记成命令的名字（弱模型实跑里记出过一堆假键）', () => {
  resetCommandRules()
  noteCommandRun('p3', 'git commit -m "改了 quote\n\nb\nCo-Authored-By: Claude Code"', { ms: 90_000 })
  assert.equal(commandVerdict('p3', 'b'), undefined)
  assert.equal(commandVerdict('p3', 'co-authored-by: claude code'), undefined)
  noteCommandRun('p3', 'node -e "const x = 1\nfunction taskChanges(n) { return 30 }\nconsole.log(x)"', { ms: 90_000 })
  assert.equal(commandVerdict('p3', 'function taskChanges 30'), undefined)
  noteCommandRun('p3', '( cd web && make dist )', { ms: 90_000 })
  assert.equal(commandVerdict('p3', '('), undefined)
  assert.equal(commandVerdict('p3', 'make dist')?.ms, 90_000)
  // 迁移 0020：旧的「上一次用时」当成一次运行带过来，学到的结论不丢
  assert.deepEqual(timesToRules({ p: { 'npm run build': { ms: 90_000, at: 'x' }, bad: {} } }), {
    p: { 'npm run build': { runs: [{ ms: 90_000, chars: 0, at: 'x' }] } },
  })
})

test('输出长不长只按它自己的输出学：过滤过的不算；只读查询、现写的脚本不会因为输出长被转走', () => {
  resetCommandRules()
  const loud = { ms: 3_000, chars: 9000 }
  for (let i = 0; i < 2; i++) {
    noteCommandRun('p5', 'npm run lint 2>&1', loud)
    noteCommandRun('p5', 'p4 opened', loud)
    noteCommandRun('p5', "python -I - <<'EOF'\nprint(1)\nEOF", loud)
    noteCommandRun('p5', 'rg -n "a" Script | Select-Object -First 60', loud)
  }
  noteCommandRun('p5', 'npm run lint 2>&1 | tail -20', { ms: 3_000, chars: 300 })
  noteCommandRun('p5', 'npm run lint | tail -20', { ms: 3_000, chars: 300 })
  noteCommandRun('p5', 'npm run lint > lint.txt', { ms: 3_000, chars: 0 })
  assert.equal(commandVerdict('p5', 'npm run lint')?.why, 'noisy', '过滤后的字数说明不了它自己短了')
  assert.equal(commandVerdict('p5', 'p4 opened'), undefined)
  assert.deepEqual(
    listCommandRules('p5').map((r) => [r.key, r.where]),
    [
      ['npm run lint', 'panel'],
      ['p4 opened', 'fg'],
    ],
  )
})
