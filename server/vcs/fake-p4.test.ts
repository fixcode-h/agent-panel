/**
 * 单测里的假 p4（./fixtures/fake-p4.mjs）和真的 p4 逐字对照：同一串命令在两边各跑一遍，退出码、stdout、stderr 都要一样。
 * 假的写错了，用它的那些单测会一直是绿的。本机没有 p4d 时跳过（npm run test:p4 -- --install）
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fakeP4Workspace } from './fixtures/fake-p4.ts'
import { noP4, startP4, type P4Result } from './fixtures/real-p4.ts'
import { p4Esc } from './p4-path.ts'

const FIELDS = 'depotFile,movedFile,clientFile,headAction,headType,headRev,haveRev,action,change'
const DEPOT = 'a.txt b.txt del.txt mv.txt gone.txt x@1.txt d/x.txt d/y.txt from.txt to.txt over.txt there.txt rv.txt'
/**
 * 一行一条命令；「写 文件」是在磁盘上写一个。@文件 换成转义过的绝对路径，!文件 换成原样的（add 认原样的），
 * CL 换成一个编号的变更列表，FSTAT 是 -ztag fstat 带上面那些字段
 */
const STEPS = `
FSTAT @a.txt @none.txt
edit -c default @a.txt
edit -c default @a.txt
edit -c CL @a.txt
edit -c default @none.txt
写 new.txt
add -c default !new.txt
add -c default !new.txt
add -c default !a.txt
add -c default !b.txt
edit -c default @new.txt
写 n@2.txt
add -c default !n@2.txt
add -f -c default !n@2.txt
FSTAT @a.txt @new.txt @n@2.txt @x@1.txt
delete -k -c default @a.txt
delete -k -c default @new.txt
delete -k -c CL @del.txt @gone.txt
delete -k -c CL @del.txt
delete -k -c default @none.txt
edit -c default @del.txt
add -c default !del.txt
FSTAT @del.txt
revert -k @del.txt
revert -k @del.txt
edit -c CL @mv.txt
edit -c default @mv.txt
delete -k -c default @mv.txt
move -k @mv.txt @mv2.txt
move -k @mv.txt @mv3.txt
move -k @new.txt @new2.txt
move -k @new2.txt @new.txt
move -k @none.txt @none2.txt
FSTAT @mv.txt @mv2.txt
edit -c default @mv.txt
add -c default !mv.txt
edit -c default @mv2.txt
add -c default !mv2.txt
delete -k -c default @mv2.txt
revert -k @mv.txt
add -d -f !mv2.txt
FSTAT @mv.txt @mv2.txt
revert -k @mv.txt
edit -c default @d/x.txt @d/y.txt
move -k @d/... @e/...
move -k @zzz/... @yyy/...
FSTAT @d/...
FSTAT @e/...
FSTAT @zzz/...
FSTAT /elsewhere/a.txt
delete -k -c default @to.txt
edit -c default @from.txt
move -k @from.txt @to.txt
edit -c default @over.txt
move -k @over.txt @there.txt
edit -c default @rv.txt
revert -a @rv.txt
写 a.txt
revert -a @a.txt
revert -a @new.txt
revert -k @new.txt
revert -k @d/x.txt
revert -k @e/...
revert -k @zzz/...
`

test(
  '假 p4 和真的说得一样：签出、新加、改名、删除、取消，已经打开着的、不在库里的、改名盖掉别的……',
  { skip: noP4 },
  async () => {
    const p4 = await startP4()
    try {
      const me = p4.workspace('me', { view: ['//depot/... //me/...'] })
      const files = DEPOT.split(' ')
      me.submit(Object.fromEntries(files.map((f) => [f, 'old'])))
      const cl = /Change (\d+)/.exec(me.must(['change', '-i'], 'Change: new\nDescription:\n\t改名\n'))![1]!
      const fake = fakeP4Workspace()
      fake.inDepot(...files)
      const side = (root: string, run: (args: string[]) => P4Result) => (line: string) => {
        const words = line.split(' ')
        if (words[0] === '写') {
          const f = path.join(root, words[1]!)
          if (existsSync(f)) chmodSync(f, 0o644)
          return writeFileSync(f, 'new')
        }
        const args = words.flatMap((w) =>
          w === 'FSTAT'
            ? ['-ztag', 'fstat', '-T', FIELDS]
            : w === 'CL'
              ? cl
              : w.startsWith('@')
                ? p4Esc(path.join(root, w.slice(1)))
                : w.startsWith('!')
                  ? path.join(root, w.slice(1))
                  : w,
        )
        const r = run(args)
        const plain = (s: string) => s.replaceAll(root, '工作区').trim()
        return { code: r.code, out: plain(r.out), err: plain(r.err) }
      }
      const real = side(me.root, (args) => me.p4(args))
      const copy = side(fake.root, (args) => {
        const r = spawnSync('p4', args, { cwd: fake.root, encoding: 'utf8' })
        return { code: r.status, out: r.stdout, err: r.stderr }
      })
      const lines = STEPS.trim().split('\n')
      const run = (f: (line: string) => unknown) => lines.map((l) => ({ 命令: l, 回: f(l) }))
      assert.deepEqual(run(copy), run(real))
    } finally {
      await p4.stop()
    }
  },
)
