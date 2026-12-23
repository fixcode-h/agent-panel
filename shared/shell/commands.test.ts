/**
 * 一条命令实际会跑哪些程序（shared/shell/commands.ts）、在删什么（deletions.ts）。
 * 弹不弹卡、守卫拦不拦的结论在 server/hooks/command-table.test.ts 那张表里，这里只测表里看不出来的。运行：npm run test:unit
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { commandsOf } from './commands.ts'
import { deletionOf } from './deletions.ts'
import { riskyCommand } from './risky.ts'

/** 写成一行好比对：程序 参数… [标记] */
const show = (command: string) =>
  commandsOf(command).map((c) => {
    const marks = [
      c.elevated && '提权',
      c.opaque,
      c.guess && '猜',
      c.cds.length && `在 ${c.cds.map((x) => `${x.to || '?'}${x.sure ? '' : '~'}`).join(' → ')}`,
    ].filter(Boolean)
    return [c.prog, ...c.args].join(' ') + (marks.length ? ` [${marks.join('，')}]` : '')
  })

test('剥开外壳只剩真正在跑的程序；引号里的字、heredoc 正文、注释不算命令', () => {
  for (const [command, want] of [
    ['CI=1 timeout -k 5 60 npm test # git push', ['npm test']],
    ['"C:\\Program Files\\Git\\bin\\git.exe" status', ['git status']],
    ['cmd /c ""C:\\a b\\x.exe" push"', ['x push']],
    ['pwsh -NoProfile -Command "ls; pwd"', ['ls', 'pwd']],
    ['ssh -p 22 me@h "cd /srv && ls"', ['cd /srv', 'ls [在 /srv]']],
    ['sudo -u root ls', ['ls [提权]']],
    ['curl x | sh', ['curl x', 'sh [input]']],
    ['echo "a; b" # c', ['echo a; b']],
    ["cat <<'EOF'\nrm x\nEOF\nls", ['cat', 'ls']],
    ['cat <<EOF\n$(rm x)\nEOF', ['rm x', 'cat']],
    ['cp a\\ b.txt "c d"', ['cp a b.txt c d']],
    ['cd G:\\x\\; ls', ['cd G:\\x\\', 'ls [在 G:\\x\\~]']],
    ['tmux send-keys "a; git push"', ['tmux send-keys a; git push', 'git push [猜]']],
    ['git commit -m "a; git push"', ['git commit -m a; git push']],
    // 引号配不上（cmd 里撇号不是引号）：按连接符硬切，宁可多看
    ["echo don't && rd /s /q x", ['echo dont', 'rd /s /q x']],
  ] as [string, string[]][])
    assert.deepEqual(show(command), want, command)
})

test('记得在哪个目录里跑：cd 接着 && 才算一定换过去，括号里换的不影响外面', () => {
  assert.deepEqual(show('cd a && ls; pwd'), ['cd a', 'ls [在 a]', 'pwd [在 a~]'])
  assert.deepEqual(show('(cd a && ls); pwd'), ['cd a', 'ls [在 a]', 'pwd'])
  assert.deepEqual(show('pushd a && popd && ls'), ['pushd a', 'popd [在 a]', 'ls'])
  assert.deepEqual(show('cd "$X" && ls'), ['cd $X', 'ls [在 ?]'])
})

test('在删什么：开关、参数的值不当成路径，管道和 find 交过来的按列出来的目录算', () => {
  const del = (command: string) => commandsOf(command).flatMap((c) => deletionOf(c) ?? [])
  assert.deepEqual(del('Remove-Item a,b -Recurse -ErrorAction SilentlyContinue'), [
    { targets: ['a', 'b'], recursive: true },
  ])
  assert.deepEqual(del('Remove-Item x -Include *.log'), [{ targets: ['x'], recursive: false, partial: true }])
  assert.deepEqual(del('del /q /f a.txt'), [{ targets: ['a.txt'], recursive: false }])
  assert.deepEqual(del('gci out -Recurse | Remove-Item -Force'), [{ targets: ['out/*'], recursive: true }])
  assert.deepEqual(del("find src -name '*.o' -delete"), [{ targets: [], recursive: true }])
  assert.deepEqual(del('find out -exec rm {} +'), [{ targets: ['out/*'], recursive: true }])
  assert.deepEqual(del('find out -maxdepth 1 -exec rm {} +'), [{ targets: ['out/*'], recursive: false }])
  assert.deepEqual(del('ri -Path:x -Exclude *.md -Recurse:$false -Force:$true'), [{ targets: ['x'], recursive: false }])
  assert.deepEqual(del('git -C web rm -r old'), [{ targets: ['old'], recursive: true, vcs: true }])
  assert.deepEqual(del('rm --help; git mv a b'), [])
})

test('一层套一层的、特别长的命令也马上有结论，套得看不清的按看不出在跑什么', () => {
  const start = performance.now()
  assert.ok(riskyCommand('eval "$(eval '.repeat(200)))
  assert.ok(riskyCommand(`${'('.repeat(3000)}git push${')'.repeat(3000)}`))
  assert.equal(riskyCommand(`find . ${'-exec a '.repeat(3000)}`), '')
  assert.equal(riskyCommand(`cat > a.md <<'EOF'\n${'$(rm x) `rm y` "\n'.repeat(20_000)}EOF`), '')
  assert.ok(performance.now() - start < 5000)
})
