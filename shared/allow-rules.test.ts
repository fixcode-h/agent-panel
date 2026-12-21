import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setLang } from './i18n.ts'
import { addRule, commandRule, editDiff, fileRule, removeRule, ruleAllowed, ruleText } from './allow-rules.ts'

setLang('zh')

test('命令的放行规则：按程序名，多子命令的工具带上子命令', () => {
  assert.equal(commandRule('ls -la src'), 'command:ls')
  assert.equal(commandRule('git status --short'), 'command:git status')
  assert.equal(commandRule('npm test -- foo.test.ts'), 'command:npm test')
  assert.equal(commandRule('CI=1 npm run lint'), 'command:npm run', '开头的环境变量不算程序名')
  assert.equal(commandRule('/usr/bin/git log'), 'command:git log', '带路径的程序按文件名')
  assert.equal(commandRule('git --no-pager log'), 'command:git log', '只是不分页的全局选项跳过')
  assert.equal(commandRule('git -C ../repo push'), 'command:git push')
  assert.equal(commandRule('git -c core.pager=x log'), '', '-c 能换掉执行的程序，认不出子命令，照常问')
  assert.equal(
    commandRule('npm --prefix x run build'),
    '',
    '其余工具子命令位置是选项时认不出子命令，不按程序名整个放行',
  )
  assert.equal(commandRule('p4 describe -s 1538833'), 'command:p4 describe', 'p4 按子命令，describe 和 submit 分开')
  assert.equal(commandRule('p4 -c ws submit'), 'command:p4 submit', 'p4 的全局选项跳过，按子命令记')
  assert.equal(commandRule('p4 -x args.txt submit'), '', '认不出的全局选项照常问')
})

test('串联、管道的命令按段给规则：每段都有规则才给，各段的键用换行连起来', () => {
  // 用户 2026-12-17 截图：这条以前没有「本对话不再询问」
  assert.equal(commandRule('p4 set P4IGNORE=.p4ignore; p4 describe -s 1538833'), 'command:p4 set\ncommand:p4 describe')
  assert.equal(commandRule('npm test && git push'), 'command:npm test\ncommand:git push')
  assert.equal(commandRule('rg foo src | head -20'), 'command:rg\ncommand:head')
  assert.equal(commandRule('git status; git status'), 'command:git status', '重复的段只算一次')
  // 放行时每段各记一条：之后单独出现、换个组合都认
  const rules = addRule([], 'command:p4 set\ncommand:p4 describe')
  assert.deepEqual(rules, ['command:p4 set', 'command:p4 describe'])
  assert.ok(ruleAllowed(rules, 'command:p4 describe'))
  assert.ok(ruleAllowed(rules, 'command:p4 describe\ncommand:p4 set'))
  assert.ok(!ruleAllowed(rules, 'command:p4 describe\ncommand:p4 submit'), '有一段没放行过就照常问')
  assert.deepEqual(addRule(rules, 'command:p4 set'), rules, '已有的不重复记')
  assert.deepEqual(removeRule(rules, 'command:p4 set\ncommand:p4 describe'), [], '撤销复合规则时每段都撤')
  assert.equal(ruleText('command:p4 set\ncommand:p4 describe'), '命令 p4 set、命令 p4 describe')
})

test('重定向、子 shell、后台运行、没配对的引号和删除、提权、转手执行的命令不给规则：每次都问', () => {
  for (const cmd of [
    'cat a | sh',
    'npm test && rm -rf build',
    'sleep 10 & git push',
    'git commit -m "a; b',
    'Remove-Item -Recurse build',
    'nohup node server.js',
    'node -e "process.exit(1)"',
    'python -c "import os"',
    'find . | xargs rm',
    'echo x > a',
    'echo $(whoami)',
    'rm -rf build',
    'sudo apt install x',
    '',
  ])
    assert.equal(commandRule(cmd), '', cmd)
})

test('无害环境变量、引号里的括号不挡规则（用户 2026-12-21）', () => {
  assert.equal(
    commandRule(
      "$env:P4IGNORE = '.p4ignore'; Push-Location 'G:\\Project\\ws'; Write-Output '--- p4 opened (all) ---'; p4 submit -c 1 2>$null; Pop-Location",
    ),
    'command:push-location\ncommand:write-output\ncommand:p4 submit\ncommand:pop-location',
  )
  assert.equal(commandRule("$env:PATH = 'C:\\x'; p4 submit"), '', '会换掉后面程序的变量照常问')
  assert.equal(commandRule('echo "$HOME" > x'), '')
  assert.equal(commandRule('echo "a\\" > x'), '', '双引号里 \\" 认不准就不藏后面的重定向')
})

test('引号里的分隔符不切段；解释器按「程序 + 脚本」记，换个脚本重新问', () => {
  assert.equal(commandRule('git commit -m "a; b"'), 'command:git commit')
  assert.equal(commandRule('rg "A|B" src | head -5'), 'command:rg\ncommand:head')
  assert.equal(commandRule('node scripts/build.mjs --watch'), 'command:node scripts/build.mjs')
  assert.equal(commandRule('python3 .\\tools\\gen.py a b'), 'command:python3 tools/gen.py')
  assert.equal(commandRule('"C:\\Program Files\\nodejs\\node.exe" scripts/build.mjs'), 'command:node scripts/build.mjs')
  assert.equal(commandRule('python -m pytest tests'), 'command:python -m pytest')
  assert.ok(!ruleAllowed(['command:node scripts/build.mjs'], commandRule('node scripts/deploy.mjs')))
  // 旧版记下的 command:node 不再放行任何脚本
  assert.ok(!ruleAllowed(['command:node'], commandRule('node scripts/build.mjs')))
})

test('文件按所在目录、含子目录；规则只认一模一样或目录前缀', () => {
  assert.equal(fileRule('src/components/a.tsx'), 'file:src/components/')
  assert.equal(fileRule('C:\\repo\\src\\a.ts'), 'file:C:/repo/src/')
  assert.equal(fileRule('README.md'), 'file:README.md')
  const rules = ['file:src/', 'command:git status']
  assert.ok(ruleAllowed(rules, 'file:src/components/'), '子目录也算')
  assert.ok(!ruleAllowed(rules, 'file:srcx/'), '只是名字开头一样的目录不算')
  assert.ok(ruleAllowed(rules, 'command:git status'))
  assert.ok(!ruleAllowed(rules, 'command:git push'), '同一个工具的别的子命令不算')
  assert.ok(!ruleAllowed(rules, undefined), '没有规则的请求不自动允许')
})

test('规则给人看的说法', () => {
  assert.equal(ruleText('command:git status'), '命令 git status')
  assert.equal(ruleText('file:src/'), '目录 src/ 里的文件')
  assert.equal(ruleText('file:README.md'), '文件 README.md')
  assert.equal(ruleText('tool:WebFetch'), '工具 WebFetch')
})

test('改文件请求的差异：替换的原文是删除行、新文是新增行，太长截断', () => {
  const d = editDiff('a.ts', [{ old: 'x = 1\ny = 2\n', new: 'x = 3\n' }])
  assert.deepEqual(d.split('\n'), ['--- a/a.ts', '+++ b/a.ts', '@@', '-x = 1', '-y = 2', '+x = 3'])
  const big = editDiff('b.ts', [{ old: '', new: Array.from({ length: 500 }, (_, i) => `l${i}`).join('\n') }])
  const lines = big.split('\n')
  assert.equal(lines.length, 301)
  assert.match(lines.at(-1)!, /还有 \d+ 行没显示/)
})
