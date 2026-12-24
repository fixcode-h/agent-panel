/**
 * 命令要删掉、挪走哪些文件（./shell-moves.ts）：留底和 P4 登记都照它，认错了会把没动的文件记成删除。
 * 登记进 P4 的效果在 server/vcs/real-p4.test.ts、server/turn/keep/keep-p4.test.ts
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { commandsOf } from '../../shared/shell/commands.ts'
import { patchMoves } from '../../shared/hooks/patch.ts'
import { commandFiles } from './shell-moves.ts'

const dir = mkdtempSync(path.join(tmpdir(), 'agent-panel-shell-moves-'))
for (const f of ['a.txt', 'b.txt', 'src/x.lua', 'src/in/y.lua', 'out/z.txt', 'node_modules/m.js']) {
  mkdirSync(path.dirname(path.join(dir, f)), { recursive: true })
  writeFileSync(path.join(dir, f), 'x')
}

test('rm、mv 的各种写法：要删哪些、从哪挪到哪；看不出来的、自己登记过的不算', async () => {
  const rel = (f: string) => path.relative(dir, f).split(path.sep).join('/')
  const look = async (command: string) => {
    const r = await commandFiles(dir, commandsOf(command))
    return [
      ...r.gone.map(rel),
      ...r.moves.map((m) => `${rel(m.from)} > ${rel(m.to)}${m.within ? ` | ${rel(m.within)}` : ''}`),
    ]
  }
  for (const [command, want] of [
    ['rm -f a.txt none.txt ../外面.txt', ['a.txt']],
    ['cd src && rm -rf in', ['src/in/y.lua']],
    ['rm -rf *', ['a.txt', 'b.txt', 'src/x.lua', 'src/in/y.lua', 'out/z.txt']],
    ['mv a.txt c.txt', ['a.txt > c.txt']],
    ['mv a.txt b.txt out/', ['a.txt > out/a.txt', 'b.txt > out/b.txt']],
    ['mv src lib', ['src > lib']],
    ['mv src/* out/', ['src/in > out/in', 'src/x.lua > out/x.lua']],
    // 去处是同一条命令里刚建的：跑之前分不清是新名字还是目录，两种都记下
    ['mkdir -p new && mv a.txt new/', ['a.txt > new | new/a.txt']],
    ['Rename-Item -Path src/x.lua -NewName w.lua', ['src/x.lua > src/w.lua']],
    // Linux 的 rename 是按规则改名，不是「旧名 新名」
    ["rename 's/a/b/' a.txt b.txt", []],
    ['p4 delete a.txt && p4 move b.txt c.txt', []],
    ['cp a.txt c.txt', []],
    ['rm "$FILE"', []],
  ] as [string, string[]][])
    assert.deepEqual((await look(command)).sort(), want.sort(), command)
})

test('会盖掉、直接改掉哪些已有的文件；目录、还没有的、项目外的不算', async () => {
  const rel = (f: string) => path.relative(dir, f).split(path.sep).join('/')
  for (const [command, over, edited] of [
    ['cp a.txt b.txt', ['b.txt'], []],
    ['cp /tmp/gen.lua src/x.lua && cp a.txt c.txt', ['src/x.lua'], []],
    ['cp /tmp/other/x.lua src/', ['src/x.lua'], []],
    ['mv -t src /tmp/x.lua', ['src/x.lua'], []],
    ['cd src && python gen.py > new.lua && mv new.lua x.lua', ['src/x.lua'], []],
    ["cd src && sed -i 's/a/b/' x.lua in/*.lua ../none.txt", [], ['src/in/y.lua', 'src/x.lua']],
    ['Set-Content -Path a.txt -Value hi', [], ['a.txt']],
    ["sed -n '1,9p' a.txt", [], []],
    ['p4 move a.txt b.txt', [], []],
  ] as [string, string[], string[]][]) {
    const r = await commandFiles(dir, commandsOf(command))
    assert.deepEqual([r.over.map(rel).sort(), r.edited.map(rel).sort()], [over, edited], command)
  }
})

test('补丁里改名的一对；只改内容、只新建的不算', () => {
  const command =
    '*** Begin Patch\r\n*** Update File: a.txt\r\n*** Move to: sub/a b.txt\r\n@@\r\n-x\r\n+y\r\n*** Update File: b.txt\n@@\n*** Add File: c.txt\n*** End Patch'
  assert.deepEqual(patchMoves({ command }), [{ from: 'a.txt', to: 'sub/a b.txt' }])
})
