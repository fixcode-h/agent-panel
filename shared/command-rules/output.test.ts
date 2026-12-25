/** 一条命令的输出怎么走（./output.ts）、只读查询不按「输出很长」算（./index.ts）。运行：npm run test:unit */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addRun, learned, type CommandRule } from './index.ts'
import { outputOf } from './output.ts'

test('输出过滤过、写进文件的不算整段进上下文；混着别的命令的单独标', () => {
  const lint = (cmd: string) => outputOf(cmd, 'npm run lint')
  for (const c of [
    'npm run lint',
    'cd web && npm run lint',
    'npm run lint 2>&1',
    'npm run lint 2> err.txt',
    'npm run lint | tee lint.log',
    'npm run lint 2>&1 | Out-String',
    "Write-Output '--- lint ---'; npm run lint",
  ])
    assert.equal(lint(c), 'whole', c)
  for (const c of [
    'npm run lint 2>&1 | tail -20',
    'npm run lint | tee lint.log | rg error',
    'npm run lint 2>&1 | Where-Object { $_ -match "error" } | Select-Object -First 60',
    'npm run lint > lint.txt 2>&1',
    'npm run lint *> $null',
    'npm run lint &> a.txt',
    '(cd web && npm run lint) | tail -5',
  ])
    assert.equal(lint(c), 'filtered', c)
  assert.equal(lint('npm run lint && cat big.log'), 'mixed', '字数里有 cat 的一份')
  assert.equal(lint('npm run lint | tail -5; npm run lint'), 'whole', '有一次整段进了上下文')
  assert.equal(outputOf('p4 opened 2>&1 | rg -n "Lua" | head -20', 'p4 opened'), 'filtered')
})

test('只读的查询不按输出长算，慢的照算；不知道字数的那几次不参与', () => {
  const runs = (...r: { ms: number; chars?: number }[]) =>
    r.reduce<CommandRule | undefined>((rule, x) => addRun(rule, { ...x, at: '' }), undefined)
  const loud = runs({ ms: 2000, chars: 9000 }, { ms: 2000, chars: 9000 })
  assert.equal(learned(loud, 'npm run lint')?.why, 'noisy')
  assert.equal(learned(loud, 'p4 opened'), undefined)
  assert.equal(learned(runs({ ms: 90_000, chars: 9000 }), 'p4 opened')?.why, 'slow')
  assert.equal(learned(runs({ ms: 2000, chars: 9000 }, { ms: 2000 }, { ms: 2000 }), 'npm run lint')?.why, 'noisy')
  assert.equal(learned(runs({ ms: 2000 }), 'npm run lint'), undefined)
})
