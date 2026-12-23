/**
 * 统一差异要和 git 出的一样：没有 git 快照的项目（P4）看差异、工作总结取代码都按 git 的写法读。
 * 拿一批两版内容分别给 `git diff --no-index` 和我们自己的，逐字对
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { countLines, unifiedDiff } from './unified.ts'
import { lineMatches } from './line-match.ts'

const dir = mkdtempSync(path.join(tmpdir(), 'agent-panel-unified-'))
test.after(() => rmSync(dir, { recursive: true, force: true }))

/** git 出的那份：去掉 index 那一行（我们没有对象编号），路径换成同一个；@@ 里省掉的「,1」补上，后面跟的函数名去掉 */
function gitDiff(a: string, b: string) {
  writeFileSync(path.join(dir, 'a'), a)
  writeFileSync(path.join(dir, 'b'), b)
  let out = ''
  try {
    execFileSync('git', ['diff', '--no-index', '--no-color', '--diff-algorithm=myers', 'a', 'b'], { cwd: dir })
  } catch (e) {
    out = String((e as { stdout: Buffer }).stdout)
  }
  return out
    .replace(/^index .*\n/m, '')
    .replace(/^diff --git .*$/m, 'diff --git a/x b/x')
    .replace(/^--- .*$/m, '--- a/x')
    .replace(/^\+\+\+ .*$/m, '+++ b/x')
    .replace(
      /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@.*$/gm,
      (_, a1, a2, b1, b2) => `@@ -${a1},${a2 ?? 1} +${b1},${b2 ?? 1} @@`,
    )
    .replace(/\n$/, '')
}
const ours = (a: string, b: string) => unifiedDiff('x', Buffer.from(a), Buffer.from(b))
const lines = (n: number, f = (i: number) => `line ${i}`) => Array.from({ length: n }, (_, i) => `${f(i)}\n`).join('')

test('和 git 的写法逐字一样：改中间、改两处离得近和离得远、开头结尾、结尾有没有换行', () => {
  const base = lines(40)
  const cases: [string, string][] = [
    [base, base.replace('line 20\n', 'LINE 20\n')],
    [base, base.replace('line 10\n', 'x\n').replace('line 16\n', 'y\n')],
    [base, base.replace('line 10\n', 'x\n').replace('line 17\n', 'y\n')],
    [base, base.replace('line 10\n', 'x\n').replace('line 30\n', '')],
    [base, `first\n${base}`],
    [base, `${base}last\n`],
    [base, base.slice(0, -1)],
    [base.slice(0, -1), base],
    [base.slice(0, -1), `${base}more`],
    [base, base.replace('line 0\n', '')],
    ['', 'a\nb\n'],
    ['a\nb\n', ''],
    ['a\r\nb\r\n', 'a\r\nc\r\n'],
    ['a', 'b'],
  ]
  for (const [a, b] of cases) assert.equal(ours(a, b), gitDiff(a, b), JSON.stringify([a.slice(-20), b.slice(-20)]))
})

test('新建、删掉的写 /dev/null；行数和差异里的加减号对得上；二进制只说一句', () => {
  const added = unifiedDiff('x', null, Buffer.from('a\nb\n'))
  assert.match(
    added,
    /^diff --git a\/x b\/x\nnew file mode 100644\n--- \/dev\/null\n\+\+\+ b\/x\n@@ -0,0 \+1,2 @@\n\+a\n\+b$/,
  )
  assert.match(
    unifiedDiff('x', Buffer.from('a\n'), null),
    /deleted file mode 100644\n--- a\/x\n\+\+\+ \/dev\/null\n@@ -1,1 \+0,0 @@\n-a$/,
  )
  assert.deepEqual(countLines(Buffer.from('a\nb\nc\n'), Buffer.from('a\nB\nc\nd\n')), { add: 2, del: 1 })
  assert.match(unifiedDiff('x', Buffer.from([0, 1]), Buffer.from([0, 2])), /Binary files a\/x and b\/x differ/)
  assert.equal(unifiedDiff('x', Buffer.from('a'), Buffer.from('a')), '')
})

test('编码只影响显示：GBK、UTF-16 的差异也是读得懂的字，只差换行符的也看得出改了', () => {
  const gbk = (tail: number[]) => Buffer.from([0xd1, 0xaa, 0xc1, 0xbf, 0x3d, ...tail, 0x0a]) // 「血量=」
  assert.match(unifiedDiff('x', gbk([0x31]), gbk([0x32])), /-血量=1\n\+血量=2$/)
  const wide = (s: string) => Buffer.from(`\ufeff${s}`, 'utf16le')
  assert.match(unifiedDiff('x', wide('甲\n乙\n'), wide('甲\n丙\n')), / 甲\n-乙\n\+丙$/)
  assert.deepEqual(countLines(Buffer.from('a\r\nb\r\n'), Buffer.from('a\nb\n')), { add: 2, del: 2 })
})

test('整个文件重新生成过：不按改动数的平方吃内存，出来的仍是一份对的差异', () => {
  const a = Array.from({ length: 6000 }, (_, i) => `old ${i}`)
  const b = Array.from({ length: 6000 }, (_, i) => (i % 500 === 0 ? `old ${i}` : `new ${i}`))
  const pairs = lineMatches(a, b, 100)
  assert.equal(pairs.length, 12)
  let [pi, pj] = [-1, -1]
  for (const [i, j] of pairs) {
    assert.ok(i > pi && j > pj && a[i] === b[j])
    ;[pi, pj] = [i, j]
  }
})
