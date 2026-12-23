/**
 * 消息里哪些行内代码算文件路径：中文名、图片扩展名、带行号要认出来；
 * console.log、a.b、版本号、网址、命令加参数不能变成点了报错的假链接。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setLang } from '@shared/i18n'
import { fileRefHtml, isBareFileName, isImagePath, linkPaths, parsePath } from '@/lib/file-path'

setLang('zh')

const path = (s: string) => parsePath(s)?.path
const line = (s: string) => parsePath(s)?.line

test('parsePath：中文目录和文件名都能认出来（截图里的路径）', () => {
  assert.equal(path('ui-shots/107-对话-图片气泡.png'), 'ui-shots/107-对话-图片气泡.png')
  assert.equal(path('截图.png'), '截图.png')
  assert.equal(path('日志/运行时.log'), '日志/运行时.log')
})

test('parsePath：图片扩展名算路径，也认得出是不是图片', () => {
  for (const s of ['a.png', 'a.jpg', 'a.jpeg', 'a.gif', 'a.webp', 'a.bmp', 'a/截图.PNG'])
    assert.equal(path(s), s, `${s} 应该认成路径`)
  assert.equal(isImagePath('ui-shots/107-对话-图片气泡.png'), true)
  assert.equal(isImagePath('web/src/lib/file-path.ts'), false)
  // 服务端不把 svg 当图片返回（会报「不是图片」），点开还是按文本看
  assert.equal(isImagePath('icon.svg'), false)
  assert.equal(path('icon.svg'), 'icon.svg')
})

test('parsePath：带行号、行号列号、Windows 路径', () => {
  assert.deepEqual(parsePath('web/src/lib/file-path.ts:42'), { path: 'web/src/lib/file-path.ts', line: 42 })
  assert.equal(line('src/a.ts:12:5'), 12)
  assert.equal(path('src/a.ts:12:5'), 'src/a.ts')
  assert.deepEqual(parsePath('C:\\work\\proj\\src\\a.ts:7'), { path: 'C:\\work\\proj\\src\\a.ts', line: 7 })
  assert.equal(path('./docs/a.md'), './docs/a.md')
  assert.equal(path('.github/workflows/ci.yml'), '.github/workflows/ci.yml')
})

test('parsePath / linkPaths：行号范围（:11-12、#L3-L9）也认，标记显示文件名和范围、不显示全路径', () => {
  // 用户 2026-12-10 截图：`G:\\…\\SPCharacterMovementGlobal.cpp:577-588` 认不出，整串红色路径占了两行
  assert.deepEqual(parsePath('G:\\P\\Src\\Move.cpp:577-588'), { path: 'G:\\P\\Src\\Move.cpp', line: 577, endLine: 588 })
  assert.deepEqual(parsePath('src/a.ts#L3-L9'), { path: 'src/a.ts', line: 3, endLine: 9 })
  const out = linkPaths('<p><code>G:\\P\\Src\\Move.cpp:577-588</code></p>')
  assert.match(out, /data-path="G:\\P\\Src\\Move.cpp" data-md-line="577"/)
  assert.ok(
    out.includes(
      '<span class="fr-name fr-short">Move</span><span class="fr-ext">.cpp</span><span class="fr-line">:577-588</span>',
    ),
    out,
  )
})

test('parsePath：文件名里的 # - _ @ 和空格不影响识别', () => {
  assert.equal(path('img#1.png'), 'img#1.png')
  assert.equal(path('assets/my-shot_2@2x.png'), 'assets/my-shot_2@2x.png')
  assert.equal(path('shots/我的 截图.png'), 'shots/我的 截图.png')
  // 绝对路径第一段可以带空格（C:/Program Files/a.txt），相对路径的第一段不行：那是命令和参数
  assert.equal(path('C:/Program Files/x/config.json'), 'C:/Program Files/x/config.json')
})

test('parsePath：网址、命令、代码、版本号、普通句子都不是路径', () => {
  for (const s of [
    'console.log',
    'a.b',
    '1.2.3',
    'https://example.com/a.png',
    'http://a.com',
    '//example.com/a.png',
    'www.example.com/a.png',
    'vscode://file/tmp/a.ts',
    'git push origin dev',
    'npm run build',
    'node scripts/e2e.mjs',
    'curl https://example.com/a.png',
    '这是一个句子',
    '这是一句话。',
    'README',
    './',
    '',
    '   ',
  ])
    assert.equal(parsePath(s), null, `「${s}」不该认成路径`)
})

test('linkPaths：行内代码换成文件标记（图标种类 + 文件名 + 灰色扩展名 + 行号），代码块里和不像路径的不动', () => {
  const html =
    '<p>截图：<code>ui-shots/107-对话-图片气泡.png</code>，改的是 <code>web/src/lib/file-path.ts:42</code>，' +
    '不是 <code>console.log</code> 也不是 <code>1.2.3</code></p>' +
    '<pre><code>ui-shots/107-对话-图片气泡.png</code></pre>' +
    '<div class="md-code"><div class="md-code-bar"><span>ts</span></div><pre><code class="hljs">src/a.ts</code></pre></div>'
  const out = linkPaths(html)
  assert.ok(
    out.includes(
      '<span class="md-path file-ref" role="button" tabindex="0" data-file-ref data-kind="image" data-path="ui-shots/107-对话-图片气泡.png">' +
        '<span class="fr-text"><span class="fr-name">107-对话-图片气泡</span><span class="fr-ext">.png</span></span></span>',
    ),
    out,
  )
  assert.match(out, /data-kind="code" data-path="web\/src\/lib\/file-path.ts" data-md-line="42"/)
  assert.ok(
    out.includes(
      '<span class="fr-name">file-path</span><span class="fr-ext">.ts</span><span class="fr-line">:42</span></span>',
    ),
  )
  assert.ok(out.includes('<code>console.log</code>'), 'console.log 不该变成链接')
  assert.ok(out.includes('<code>1.2.3</code>'), '版本号不该变成链接')
  // 代码块里的原样保留（外面那层 <pre> 整个跳过）
  assert.ok(out.includes('<pre><code>ui-shots/107-对话-图片气泡.png</code></pre>'), '代码块里的路径不该被标成链接')
  assert.ok(out.includes('<code class="hljs">src/a.ts</code>'), '带语言栏的代码块不该被标成链接')
  assert.equal(out.match(/data-file-ref/g)?.length, 2)
})

test('linkPaths：截图里那种表格路径认成表格，带目录的 Office 文档也认', () => {
  const out = linkPaths(
    '<p><code>Project/Designer/Excel/FunctionalNPC/C_FunctionalNPCInfo.xlsx</code> 和 <code>docs/需求.docx</code></p>',
  )
  assert.match(out, /data-kind="sheet" data-path="Project\/Designer\/Excel\/FunctionalNPC\/C_FunctionalNPCInfo.xlsx"/)
  assert.match(out, /data-kind="doc" data-path="docs\/需求.docx"/)
})

test('linkPaths：单独的文件名按行内代码显示，带目录的才是文件标记（用户 2026-11-07 定）', () => {
  const out = linkPaths(
    '<p><code>s_CSM_CompanionNPCSystem.lua</code>、<code>Markdown.tsx:42</code>、<code>需求.docx</code>、' +
      '<code>./a.ts</code>、<code>C:\\x\\b.lua</code></p>',
  )
  assert.ok(out.includes('<code>s_CSM_CompanionNPCSystem.lua</code>'), out)
  assert.ok(out.includes('<code>Markdown.tsx:42</code>'), out)
  assert.ok(out.includes('<code>需求.docx</code>'), out)
  assert.match(out, /data-path="\.\/a\.ts"/)
  assert.match(out, /data-path="C:\\x\\b\.lua"/)
})

test('linkPaths：链接文字就是文件名时按普通标记画（灰色扩展名、行号照常）', () => {
  const out = linkPaths('<p><a href="src/a_b.lua:42">a_b.lua</a></p>')
  assert.ok(
    out.includes(
      '<span class="fr-name fr-short">a_b</span><span class="fr-ext">.lua</span><span class="fr-line">:42</span>',
    ),
    out,
  )
})

test('fileRefHtml：短文件名带 fr-short，样式不给它留最小宽度：留了会比文字宽，把后面的行号裁掉半截', () => {
  // cart.ts:20 曾经只露出「cart.ts:2」，行号看着就是错的
  assert.match(fileRefHtml({ path: 'src/cart.ts', line: 20 }), /<span class="fr-name fr-short">cart<\/span>/)
  assert.match(fileRefHtml({ path: 'src/shopping-cart.ts', line: 20 }), /<span class="fr-name">shopping-cart<\/span>/)
  // 链接文字短的一样：[配置](src/a.ts:20) 曾经多宽都只露出「配置:」；文字里带样式的按看得见的字数算
  const label = (s: string) => fileRefHtml({ path: 'src/a.ts', line: 20 }, { label: s })
  assert.match(label('配置'), /<span class="fr-name fr-short">配置<\/span>/)
  assert.match(label('<strong>cfg</strong>'), /<span class="fr-name fr-short"><strong>cfg<\/strong><\/span>/)
})

test('linkPaths：同一条消息里同名不同路径的，名字前面补上一级目录', () => {
  const out = linkPaths('<p><code>client/Config.ts</code>、<code>server/Config.ts</code>、<code>a/b.ts</code></p>')
  assert.ok(out.includes('<span class="fr-dim">client/</span><span class="fr-name fr-short">Config</span>'))
  assert.ok(out.includes('<span class="fr-dim">server/</span><span class="fr-name fr-short">Config</span>'))
  assert.ok(!out.includes('<span class="fr-dim">a/</span>'), '不重名的不补目录')
})

test('linkPaths：指向本机文件的 Markdown 链接换成文件标记，显示链接文字；网页链接不动', () => {
  const out = linkPaths(
    '<p><a href="src/App.tsx" target="_blank">入口组件</a>、<a href="docs/a.md">docs/a.md</a>、' +
      '<a href="https://example.com/a.ts" target="_blank">网页</a>、<a href="#x">锚点</a></p>',
  )
  assert.match(
    out,
    /data-path="src\/App.tsx"><span class="fr-text"><span class="fr-name fr-short">入口组件<\/span><\/span><\/span>/,
  )
  // 链接文字就是路径时按文件名显示
  assert.match(
    out,
    /data-path="docs\/a.md"><span class="fr-text"><span class="fr-name fr-short">a<\/span><span class="fr-ext">.md<\/span>/,
  )
  assert.ok(out.includes('<a href="https://example.com/a.ts" target="_blank">网页</a>'))
  assert.ok(out.includes('<a href="#x">锚点</a>'))
})

test('linkPaths：转义过的字符还原后再判断，属性里的 & 和引号再转义回去', () => {
  const out = linkPaths('<p><code>a&amp;b/x.ts</code> 和 <code>&lt;div&gt;</code></p>')
  assert.match(out, /data-path="a&amp;b\/x.ts"/)
  assert.ok(out.includes('<code>&lt;div&gt;</code>'), '转义后的 HTML 不是路径')
})

test('单独的文件名：悬停时去对话目录里找完整路径；带目录的、不像文件的不算', () => {
  assert.equal(isBareFileName('s_CSM_CompanionNPCSystem.lua'), true)
  assert.equal(isBareFileName('store.ts:52'), true)
  assert.equal(isBareFileName('web/src/cart/store.ts'), false)
  assert.equal(isBareFileName('console.log'), false)
  assert.equal(isBareFileName('removeItem'), false)
})
