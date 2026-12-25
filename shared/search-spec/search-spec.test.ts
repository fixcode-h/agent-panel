/**
 * 搜索规范（shared/search-spec/，用户 2026-11-27 定：不合规范的搜索直接退回并告诉怎么写）。
 * 用例取自 2026-11-25 ~ 11-27 的任务导出里 Agent 真实发过的命令。运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import {
  checkSearchCommand,
  searchSpecDenyText,
  searchSpecPrompt,
  SEARCH_BY_TYPE,
  softOnly,
  type SpecCtx,
} from './index.ts'
import { FIND_LANGS } from '../capability-router/find/types.ts'

const ctx: SpecCtx = {
  cwd: '/p',
  excludes: ['Saved', 'Intermediate'],
  resolve: (b, p) => path.posix.resolve(b, p),
  scopeOf: (a) =>
    a === '/p'
      ? 'project-root'
      : a === '/' || a === '/home/u'
        ? 'too-wide'
        : a.startsWith('/home/u/.vscode')
          ? 'tool-dir'
          : a.startsWith('/home/u/.agents') || a.startsWith('/home/u/.claude')
            ? 'skill-dir'
            : 'ok',
}
const check = (cmd: string) => checkSearchCommand(cmd, ctx)
const fixed = (cmd: string) => check(cmd)[0]?.fixed

test('合规范的照常放行：rg 限定目录、从项目根带类型、只看一层的 ls、过滤别的命令输出', () => {
  for (const cmd of [
    `cd "/p/Project/Content/Script" && rg -n --no-heading "Dispatch\\(" "Module/X/" | head -20; echo "=== X ==="`,
    `rg -n foo -g '*.lua'`,
    `rg -n -t cpp Foo`,
    `rg --files Content -g '*Clink*.uasset'`,
    `ls Project/Designer/ExcelTool/`,
    `Get-ChildItem Project/x | Select-Object Name`,
    `p4 opened 2>&1 | grep -i "clinkglasses"`,
    `git status --short | Select-String lua`,
    `cat a.lua && echo === && rg -n X scripts | head`,
  ])
    assert.deepEqual(check(cmd), [], cmd)
})

test('grep / find / Get-ChildItem / Select-String / findstr / ls -R 退回并给出等价的 rg', () => {
  assert.equal(
    fixed(`grep -rn "EnterInteract\\|InteractiveAction" "Project/Content/Script/Module" --include=*.lua | head -20`),
    `rg -n 'EnterInteract|InteractiveAction' Project/Content/Script/Module -g '*.lua'`,
    'grep 的基本正则 \\| 换成 rg 的 |',
  )
  assert.equal(
    fixed(`grep -n "^function" "Project/x.lua" | head -30`),
    `rg -n '^function' Project/x.lua`,
    '单文件也只用 rg',
  )
  assert.equal(
    fixed(`grep -c "990001" "Project/a.txt" 2>/dev/null`),
    `rg -c 990001 Project/a.txt`,
    '重定向不当成路径；原来没写 -n 的不加',
  )
  assert.equal(fixed(`grep -rn "a(b)" src`), `rg -n 'a\\(b\\)' src`, '基本正则里不带反斜杠的括号是普通字符')
  assert.equal(
    fixed(`find Project/Content -iname "*ClinkGlasses*" -not -path "*/ScriptBytecode/*"`),
    `rg --files Project/Content --iglob '*ClinkGlasses*' -g '!**/ScriptBytecode/**'`,
    'find 的 * 跨目录，rg 的 * 只管一层',
  )
  assert.equal(fixed(`ls -R Project/x`), `rg --files Project/x`)
  assert.equal(
    fixed(`Select-String -Path "src\\*.lua" -Pattern "PlaySequence"`),
    `rg -n -i --max-depth 1 PlaySequence src -g '*.lua'`,
    'Select-String 默认不分大小写、路径通配拆成起点和 -g，只搜那一层',
  )
  assert.equal(fixed(`findstr /s /i /c:"Foo Bar" *.cpp`), `rg -n -F -i 'Foo Bar' -g '*.cpp'`)
  assert.equal(fixed(`git grep -n Foo -- src`), `rg -n Foo src`)
})

test('换算不出的只给建议，不拿出半截命令', () => {
  const v = check(`find Project/Content/TableData -newermt "2026-11-26 17:00" -type f 2>/dev/null | sort`)
  assert.equal(v.length, 1)
  assert.equal(v[0].fixed, undefined)
  assert.match(v[0].advice.join(), /p4 opened/)
  assert.ok(
    v[0].whys.some((w) => /吞掉/.test(w)),
    '吞报错也一起指出',
  )
})

test('rg 也要合规范：-r、\\|、--no-ignore、吞报错、项目根不带类型、范围太大、翻程序', () => {
  assert.equal(fixed('rg -rn foo src'), 'rg -n foo src')
  assert.equal(fixed('rg -n "A\\|B" src -uu'), 'rg -n "A|B" src')
  assert.match(check('rg -n "A\\|B" src -uu')[0].advice.join(), /把那个目录明确写成起点/, '排除目录要写成起点')
  assert.equal(fixed('rg -n foo src --no-ignore 2>/dev/null'), 'rg -n foo src')
  assert.match(check('rg -n foo')[0].whys.join(), /项目根/)
  assert.match(check('rg -n foo .')[0].whys.join(), /项目根/)
  assert.match(check('rg -n foo /')[0].whys.join(), /范围太大/)
  assert.match(check('cd / && rg -n foo')[0].whys.join(), /范围太大/, 'cd 换过的目录也算')
  const prog = check(`Get-ChildItem -Path "/p" -Recurse -Filter "luac*.exe" -ErrorAction SilentlyContinue`)[0]
  assert.match(prog.whys.join(), /翻找程序/)
  assert.equal(prog.fixed, undefined, '找程序不给 rg 改法')
  assert.match(check(`find "/home/u/.vscode/extensions" -maxdepth 5 -iname 'luac*'`)[0].whys.join(), /程序目录/)
})

test('只差 2>/dev/null 一处的放行（用户 2026-12-23）；还差别的、别的吞报错写法照旧退回', () => {
  for (const cmd of [
    'rg -n foo src 2>/dev/null',
    'rg -n foo src 2> /dev/null | head -20',
    'rg -n foo src 2>$null',
    'rg -n "$word" src 2>/dev/null',
    "cd src && rg --files -g '*.lua' 2>/dev/null; rg -n foo src 2>/dev/null",
  ]) {
    assert.ok(softOnly(check(cmd)), cmd)
  }
  for (const cmd of [
    'grep -rn foo src 2>/dev/null',
    'rg -rn foo src 2>/dev/null',
    'rg -n foo . 2>/dev/null',
    'rg -n foo src --no-ignore 2>/dev/null',
    'rg -n foo src 2>/dev/null; grep -rn bar src',
    'rg -n foo src --no-messages',
    'rg -n foo src --no-messages 2>/dev/null',
    'rg -n foo src 2>nul',
    'Get-ChildItem src -Recurse -Filter *.lua -ErrorAction SilentlyContinue',
  ]) {
    const v = check(cmd)
    assert.ok(v.length && !softOnly(v), cmd)
  }
  assert.equal(softOnly(check('rg -n foo src')), false, '本来就合规范的不算')
})

test('退回说明：逐段列出问题和改法，最后指回规范', () => {
  const text = searchSpecDenyText(check(`grep -rn foo src && find . -name '*.lua'`))
  assert.match(text, /^【面板】/)
  assert.match(text, /1\. `grep -rn foo src`/)
  assert.match(text, /2\. `find \. -name '\*\.lua'`/)
  assert.match(text, /改成：`rg --files -g '\*\.lua'`/)
  assert.match(text, /搜索规范/)
})

test('规范正文：每一类文件都有写法，排除目录要写成起点', () => {
  for (const id of FIND_LANGS) assert.ok(SEARCH_BY_TYPE[id].lines.length, id)
  const p = searchSpecPrompt({ excludes: ['Saved', 'Intermediate'], git: true, enforced: true })
  assert.match(p, /## 搜索规范/)
  assert.match(p, /排除目录里（Saved、Intermediate）时[^\n]*明确写成起点/)
  assert.match(p, /\.gitignore/)
  assert.match(p, /Lua[\s\S]*C\+\+[\s\S]*配置、数据/)
  assert.match(p, /直接退回/)
  // 守卫没开的对话：规范一条不少，只是不说会被退回
  const loose = searchSpecPrompt({ excludes: ['Saved', 'Intermediate'], git: true, enforced: false })
  assert.doesNotMatch(loose, /退回|强制/)
  // 守卫开着时多一句例外：只差 2>/dev/null 的照跑，不说做不到的「会退回」
  assert.match(p, /看起来像没搜到（只差前两种的照跑，事后提醒）/)
  assert.doesNotMatch(loose, /照跑/)
  assert.ok(p.replace('（只差前两种的照跑，事后提醒）', '').includes(loose.slice(loose.indexOf('\n'))), '其余原文一样')
})

test('在技能目录、CLI 用户目录里翻找技能文件：退回并说技能在这一轮的技能目录（2026-12-01 实跑）', () => {
  const v = check(
    `rg --files "/home/u/.agents/skills" -g '*gametest*'; echo "---"; rg -l "ue-gametest-verify" /home/u/.claude`,
  )
  assert.equal(v.length, 2)
  assert.ok(v.every((x) => x.whys.some((w) => w.includes('技能'))))
  assert.ok(searchSpecDenyText(v).includes('这一轮技能目录'))
  assert.ok(searchSpecPrompt({ excludes: [], enforced: true }).includes('不在技能目录'))
})

test('管道里只过滤前一段输出的不算搜索，参数写法换算不出 rg 也一样；给了文件或递归的照常退回', () => {
  for (const cmd of [
    // 2026-12-23 导出里被退回的原句
    `p4 clients -u qimei.hong 2>$null | Select-String -Pattern 'hong_1_1' -CaseSensitive:$false`,
    `p4 clients | sls 'a' -AllMatches -Encoding utf8`,
    `p4 clients | Select-String -Pattern:'a b' -NotMatch`,
    `p4 clients | Select-String -Pattern 'hong_1_1', 'hong_2' -Encoding utf8`,
    `p4 clients | Select-String -Pattern '-Path:foo' -AllMatches`,
    `p4 opened | grep -P '\\d+' -A 3`,
    `p4 opened | grep --line-buffered foo`,
    `p4 opened | grep --null -e foo`,
    `tasklist | findstr /b UnrealEditor`,
  ])
    assert.deepEqual(check(cmd), [], cmd)
  for (const cmd of [
    `echo x | Select-String -Pattern foo -Path Source\\a.cpp -Encoding utf8`,
    `echo x | Select-String foo Source\\a.cpp -Encoding utf8`,
    `echo x | grep -P foo Source/a.cpp`,
    `echo x | grep -rP foo`,
    `echo x | findstr /b foo a.txt`,
  ])
    assert.equal(check(cmd).length, 1, cmd)
  assert.equal(
    fixed(`Select-String -Path src\\a.lua -Pattern foo -CaseSensitive:$true -AllMatches`),
    `rg -n foo 'src\\a.lua'`,
  )
  assert.equal(fixed(`Select-String -Pattern 'a', 'b' -Path src\\x.lua -Quiet`), `rg -n -i -l -e a -e b 'src\\x.lua'`)
  // 引号里的逗号是要搜的内容，不是数组分隔；引号外的才是
  assert.equal(
    fixed(`Select-String 'SetTimer(Handle, this' Source\\a.cpp`),
    `rg -n -i 'SetTimer(Handle, this' 'Source\\a.cpp'`,
  )
  assert.equal(fixed(`Select-String -Pattern 'Health,' Source\\a.cpp`), `rg -n -i Health, 'Source\\a.cpp'`)
  assert.equal(fixed(`Select-String 'a', 'b,c' x.lua,y.lua`), `rg -n -i -e a -e b,c x.lua y.lua`)
})

/**
 * 「改成：……」Agent 多半照抄：变量换成单引号就成了找字面的 $f，PowerShell 管道后面拿不到对象。
 * 照抄会跑不通或意思变了的都不给，只说规则、原因和写法示例（退回本身不放宽）
 */
const NO_COPY: Record<string, string[]> = {
  变量或命令替换: [
    `grep -rn "$name" src`,
    `grep -rn "\${name}Ctrl" src`,
    `grep -rn "$(cat words.txt)" src`,
    'grep -rn `cat words.txt` src',
    `Get-ChildItem -Path $dst -Recurse -Filter *.lua`,
    `Get-ChildItem -Path "$root/src" -Recurse -Filter *.lua`,
    `findstr /s foo %SRC%\\*.lua`,
    `rg -rn "$name" src`,
    `rg -n "$name" src 2>/dev/null`,
  ],
  结果后面接着管道: [
    `Get-ChildItem src -Recurse -Filter *.lua | Select-Object FullName`,
    `gci src -Recurse | Select-String foo`,
    `ls src -Recurse -Filter *.lua | Where-Object { $_.Length -gt 10 } | ForEach-Object { $_.FullName }`,
    `Select-String -Path src/*.lua -Pattern foo | ForEach-Object { $_.Path }`,
  ],
  '没配对的引号|认不准|重定向': [
    `grep -rn "foo src`,
    `echo $(date); grep -rn foo src`,
    `cat <<EOF > a.txt\nfoo\nEOF\ngrep -rn foo src`,
    `bash -lc "grep -rn \\"foo bar\\" src"`,
    `(cd src && grep -rn foo lib)`,
    `Get-ChildItem -Recurse "src\\" -Filter "*.lua"`,
    `rg -n A\\|B src`,
    `grep -rn foo\\|bar src`,
    `grep -rn foo ~/other/src`,
    `grep -rn foo src/{a,b}`,
    `find src/*/lib -name x.lua`,
    `grep -rn foo src > out.txt`,
  ],
}

test('照抄会跑不通的命令不给「改成」：照样退回，说清原因并附写法示例', () => {
  for (const [why, cmds] of Object.entries(NO_COPY))
    for (const cmd of cmds) {
      const v = check(cmd)
      assert.equal(v.length, 1, `照样退回：${cmd}`)
      assert.equal(v[0].fixed, undefined, cmd)
      assert.match(v[0].noFixed ?? '', new RegExp(why), cmd)
      assert.match(v[0].example ?? '', /^rg (-n|--files) /, cmd)
      const text = searchSpecDenyText(v)
      assert.doesNotMatch(text, /改成：/, cmd)
      assert.match(text, /没给改好的命令：[^\n]+\n(.*\n)*? {3}照这个写法自己改：`rg /, cmd)
    }
  // 单引号里的 $、正则结尾的 $、PowerShell 的 $null / $true 都不是变量；纯文字的管道换了程序照样能接
  for (const [cmd, want] of [
    [`grep -rn '$name' src`, `rg -n '\\$name' src`],
    [`grep -rn '^a$\\|b^c[$|^]' src`, `rg -n '^a$|b\\^c[$|^]' src`],
    [`grep -rhn "foo$" src`, `rg -n -I 'foo$' src`],
    [`grep -rn "\\$name" src`, `rg -n '\\$name' src`],
    [`grep -rn foo src 2>$null | Select-Object -First 5`, `rg -n foo src`],
    [`grep -rn "a|b;c" src 2>&1 | head`, `rg -n 'a[|]b;c' src`],
    [`rg -n "$" src/{a,b} 2>/dev/null`, `rg -n "$" src/{a,b}`],
  ])
    assert.equal(fixed(cmd), want, cmd)
})

test('改好的命令自己也要合规范；换算不能把意思换反、丢掉参数', () => {
  // 换成 rg 了但起点还是项目根、又没写类型：照抄会再被退回一次，只说要补什么
  const root = check('grep -rn foo .')[0]
  assert.equal(root.fixed, undefined)
  assert.match(root.advice.join(), /加上文件类型/)
  assert.match(root.example ?? '', /模块目录/)

  assert.equal(fixed(`find src -not -name '*.lua' -type f`), `rg --files src -g '!*.lua'`, '-not 不能丢')
  assert.equal(
    fixed(`find src -name '*.lua' -print0 | xargs -0 wc -l`),
    `rg --files -0 src -g '*.lua'`,
    '后面的 xargs -0 要 \\0 分隔',
  )
  // -r 真的是「替换」时去掉它就变了；照 grep 习惯写的 -rE 里 -E 在 rg 里是编码，一起去掉
  for (const cmd of [`rg -o 'x(\\d+)' -r '$1' src`, `rg -rfoo bar src`, `rg foo -r bar src`]) {
    assert.equal(fixed(cmd), undefined, cmd)
    assert.match(check(cmd)[0].advice.join(), /--replace/, cmd)
  }
  assert.equal(fixed(`rg -rnE "a|b" src`), `rg -n "a|b" src`)
  assert.equal(fixed(`rg foo -r src`), `rg foo src`)
  // 选项不逐个认的程序、带版本的 git grep 只给写法
  for (const cmd of [`fd -e lua foo src`, `fd 'foo.*' src`, `ag -G '\\.lua$' foo src`, `tree -L 2 src`]) {
    assert.equal(fixed(cmd), undefined, cmd)
    assert.match(check(cmd)[0].advice.join(), /rg /, cmd)
  }
  assert.match(check('git grep foo HEAD~1 -- src')[0].advice.join(), /git show/)
  assert.equal(fixed(`fd foo src`), `rg --files src --iglob '*foo*'`)
})

test('给出的改法照抄就能跑、结果不变（2026-12-23 拿真的 grep、find、rg 逐条比过）', () => {
  for (const [cmd, want, why] of [
    // 反斜杠不加引号会被 bash 吃掉：\bfoo\b 成了 bfoob，一条都搜不到还不报错
    ['grep -rn "\\bfoo\\b" src', "rg -n '\\bfoo\\b' src", '正则里的反斜杠'],
    ['grep -rn foo "G:\\Game\\Source"', "rg -n foo 'G:\\Game\\Source'", 'Git Bash 里的 Windows 路径'],
    ['grep -rn foo src --include=\\*.ts', "rg -n foo src -g '*.ts'", '给 shell 看的 \\* 不带进通配'],
    ['find src -name \\*.ts', "rg --files src -g '*.ts'", ''],
    ["grep -rn -e '->Foo' src", "rg -n -e '->Foo' src", '- 开头的词不写 -e 会被当成参数'],
    ['grep -rn --include="*.ts" -- "foo" src', "rg -n foo src -g '*.ts'", '-- 后面再跟 -g 就成了路径'],
    ['grep -rn -2 foo src', 'rg -n -C 2 foo src', '-2 是前后各两行，不是要搜的词'],
    ['grep -rnE "struct Foo {" src', "rg -n 'struct Foo \\{' src", 'rg 里单独的 { 是语法错误'],
    ['grep -rnE "a{2,3}" src', "rg -n 'a{2,3}' src", '重复次数照旧'],
    ['grep -rn "*.ts" src', "rg -n '\\*.ts' src", '基本正则开头的 * 是普通字符'],
    ['grep -rn "x[[]" src', "rg -n 'x[\\[]' src", ''],
    ['grep -rn "[[:space:]]foo" src', "rg -n '[[:space:]]foo' src", ''],
    ['grep -roh "foo[A-Z]*" src | sort | uniq -c', "rg -o -I 'foo[A-Z]*' src", '多了行号，后面的 uniq 全数错'],
    ['grep -n foo *.txt', "rg -n --max-depth 1 foo -g '*.txt'", 'shell 展开的通配只有一层，不限层数会扫整个项目'],
    ['grep -rn foo src/*', "rg -n foo src -g '*'", '展开出目录、又带 -r 的照样往下搜'],
    ['Select-String -Path src/*.lua -Pattern foo', "rg -n -i --max-depth 1 foo src -g '*.lua'", ''],
    [
      'find src -not -path "*/x/*" -name "*.ts"',
      "rg --files src -g '*.ts' -g '!**/x/**'",
      '排除写在前面会被 *.ts 又放回来',
    ],
    ["find src \\( -name '*.ts' -o -name '*.js' \\)", "rg --files src -g '*.ts' -g '*.js'", '\\( 不是起点'],
  ])
    assert.equal(fixed(cmd), want, `${cmd}：${why}`)

  for (const [cmd, why] of [
    [`rg -rn "foo" src --include='*.ts'`, /rg 不认/],
    ['grep -rn "\\(a\\)\\1" src', /认不准/],
    [`grep -rn 'C:\\\\Game' src`, /认不准/],
    [`find src -name 'a*' -name '*.ts'`, /认不准/],
  ] as const) {
    assert.equal(fixed(cmd), undefined, cmd)
    assert.match(check(cmd)[0].noFixed ?? '', why, cmd)
  }
  // 没写 -type f 又没有扩展名的多半在找目录，rg --files 只列文件，照抄会以为没有
  assert.match(check('find src -name Weapons')[0].advice.join(), /找的是目录就用 ls/)
  assert.equal(fixed('find src -type f -name Makefile'), 'rg --files src -g Makefile')
  assert.match(check(`git grep foo -- src ':!src/x'`)[0].advice.join(), /-g '!目录\/'/)
  // -F 是按原文找，把 \| 换成 | 找的就是另外的字
  assert.equal(fixed(`rg -F 'a\\|b' src`), undefined)
  assert.match(check(`rg -F 'a\\|b' src`)[0].advice.join(), /-e A -e B/)
})

test('整条切不准时管道后面的照样分开看：不把 Select-Object 的参数说成搜索命令的（用户 2026-12-25 的真实对话）', () => {
  const v = check(
    `$f = "/p/client (4).log"\nSelect-String -Path $f -Pattern 'BugItGo|139022' | Select-Object -First 30 | ForEach-Object { "$($_.LineNumber): $($_.Line)" }`,
  )
  assert.equal(v.length, 1)
  assert.equal(v[0].seg, `Select-String -Path $f -Pattern 'BugItGo|139022'`)
  assert.doesNotMatch(searchSpecDenyText(v), /-First/)
  assert.match(searchSpecDenyText(v), /变量/)
  // 管道后面过滤前一段输出的不算搜索，括号里的 | 不切
  assert.deepEqual(check(`$n = $(p4 opened); p4 opened | Select-String foo`), [])
})
