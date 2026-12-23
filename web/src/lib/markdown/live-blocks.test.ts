/**
 * 流式输出按块增量画（live-blocks.ts、reply-html.ts）：每一步画出来的都要和把整段重新画一遍的一样，
 * 写完了的块不再重算。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { LiveBlocks } from '@/lib/markdown/live-blocks'
import { LiveReply, replyHtml, type ReplyOpts } from '@/lib/markdown/reply-html'
import { renderDoc, renderLiveBlocks } from '@/lib/workflow-doc'

const NONE = new Set<string>()
const paint = (x: Parameters<typeof renderLiveBlocks>[0]) => renderLiveBlocks(x, NONE)
const PLAIN: ReplyOpts = { teamNames: NONE, cards: true, act: false, jump: false, link: false, refsOpen: true }

/** 从头写到尾，每次多 step 个字；每一步都和整段重画的比 */
function write(doc: string, step = 1) {
  const live = new LiveBlocks()
  for (let i = step; i < doc.length + step; i += step) {
    const text = doc.slice(0, i)
    assert.equal(live.update(text, paint).join(''), renderDoc(text, NONE, true), `写到 ${JSON.stringify(text)}`)
  }
  return live
}

test('写完的块只画一次，前面的块一直是同一段 HTML', () => {
  const doc = Array.from({ length: 40 }, (_, i) => `第 ${i} 段，\`a${i}.ts\` 和 **重点**`).join('\n\n')
  const live = new LiveBlocks()
  const drawn = new Map<string, number>()
  let before: string[] = []
  for (let i = 1; i <= doc.length; i += 5) {
    const now = live.update(doc.slice(0, i), (x) => {
      const raw = x.map((b) => b.raw).join('')
      drawn.set(raw, (drawn.get(raw) ?? 0) + 1)
      return paint(x)
    })
    // 最后两块还没定稿，其余的不许变
    before.slice(0, -2).forEach((html, k) => assert.equal(now[k], html))
    before = now
  }
  assert.equal(before.length, 40)
  // 第 0 段写完、后面又有了两行之后就不再画；从头重画的话是 180 多次
  assert.ok(drawn.get(doc.split('\n\n')[0])! < 12, `第 0 段画了 ${drawn.get(doc.split('\n\n')[0])} 次`)
})

test('还没写完的代码块、表格、列表、引用、HTML、公式：每个字都和整段重画的一样', () => {
  write('先看代码\n\n```ts\nconst a = 1\n\n\nconst b = 2\n```\n\n后面的话\n再一行\n')
  write('| 列 | 数 |\n| --- | --: |\n| a | 1 |\n| b | 2 |\n\n表格后面\n第二行\n')
  write('1. 第一步\n\n2. 第二步\n\n   续行的一段\n\n   - 子项\n\n3. 第三步\n\n列表后面\n第二行\n')
  write('> 引用一\n\n> 引用二\n>\n> - 里面的列表\n\n正文\n第二行\n')
  write('<div>\n\n里面的 **字**\n\n</div>\n\n<details>\n<summary>展开</summary>\n\n内容\n\n</details>\n\n正文\n二\n')
  write('公式\n\n$$\na = b\n\nc = d\n$$\n\n\\[\nx\n\n\\]\n\n后面\n第二行\n')
  write('标题一\n===\n\n标题二\n---\n\n段落\n\n---\n\n    缩进的代码\n\n    又一段\n\n末尾\n第二行\n')
  write('换行是 CRLF\r\n\r\n- 一\r\n\r\n- 二\r\n\r\n后面\r\n第二行\r\n')
})

test('随便拼的写法：每一步都和整段重画的一样', () => {
  const bits =
    '段落 `a.ts` **粗**|第二行|## 标题|- 项目一|- 项目二|  续行|  - 子项|1. 第一|2. 第二|* 星|---|===|> 引用|> - 引用列表|```ts|```|````|~~~|x = 1|\\| a \\| b \\||\\|---\\|---\\||\\| 1 \\| 2 \\||    缩进|<div>|</div>|<!-- 注释|-->|$$|x^2|$$x$$|\\[|\\]|[b][a]|@小明 看|||||||   '
      .split(/(?<!\\)\|/)
      .map((x) => x.replace(/\\\|/g, '|'))
  let seed = 20261223
  const rand = (n: number) => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return Math.floor((seed / 2 ** 32) * n)
  }
  for (let n = 0; n < 400; n++)
    write(Array.from({ length: 4 + rand(18) }, () => bits[rand(bits.length)]).join('\n'), 1 + rand(5))
})

test('外层 ```markdown 还没写到结尾：里面的代码块一直包在里面', () => {
  const doc = '文档：\n\n```markdown\n# 标题\n\n```ts\nconst a = 1\n```\n\n里面的话\n第二行\n```\n\n外面的话\n第二行\n'
  const live = new LiveBlocks()
  let html: string[] = []
  for (let i = 1; i <= doc.length; i++) {
    html = live.update(doc.slice(0, i), paint)
    // 只有「文档：」和外层这一块；以前外层没写完时，里面的 ``` 会先把它关掉，后面的字掉到外面来
    if (doc.slice(0, i).endsWith('里面的话\n')) assert.equal(html.length, 2)
  }
  assert.equal(html.length, 3)
  assert.equal(html.join(''), renderDoc(doc, NONE, true))
})

test('前面定义过的链接后面认得；写在最后的等写完那次整段画时才认', () => {
  const live = new LiveBlocks()
  const early = '[a]: https://example.com/a\n\n第一段\n第二行\n\n看 [这里][a]\n第二行\n'
  let html = ''
  for (let i = 1; i <= early.length; i++) html = live.update(early.slice(0, i), paint).join('')
  assert.match(html, /<a href="https:\/\/example\.com\/a"/)
  const late = '看 [这里][b]\n\n第二段\n第二行\n\n[b]: https://example.com/b'
  const reply = new LiveReply()
  let blocks: string[] = []
  for (let i = 1; i <= late.length; i++) blocks = reply.update(late.slice(0, i), PLAIN)
  assert.ok(!blocks.join('').includes('<a '))
  assert.match(replyHtml(late, PLAIN, false), /<a href="https:\/\/example\.com\/b"/)
})

test('前面写过的内容被换掉时从头画，不留旧的', () => {
  const live = new LiveBlocks()
  live.update('旧的第一段\n\n旧的第二段\n第二行\n', paint)
  const next = '新的内容\n\n第二段\n第二行\n'
  assert.equal(live.update(next, paint).join(''), renderDoc(next, NONE, true))
})

test('一直没有结尾的 $$ 不会让后面的都不定稿', () => {
  const doc = '$$ 是当前进程号\n\n' + Array.from({ length: 400 }, (_, i) => `第 ${i} 段说明文字，凑够长度`).join('\n\n')
  const live = new LiveBlocks()
  for (let i = 500; i < doc.length; i += 500) live.update(doc.slice(0, i), paint)
  let drawn = 0
  live.update(doc, (x) => {
    drawn++
    return paint(x)
  })
  assert.ok(drawn < 320, `最后一次还重画了 ${drawn} 块`)
})

test('正在写的回复：总结卡、文件标记、涉及的代码都在，写完了的正文不重画', () => {
  const doc =
    '改好了 `web/src/a.ts`\n\n第二段\n第二行\n\n### 修复｜列表点不动\n- **原因**：少写了\n- **验证**：跑了\n\n卡片后面 `web/src/b.ts`\n\n又一段\n第二行\n\n### 涉及的代码\n\n- `web/src/c.ts`\n- `web/src/d.ts`\n'
  const o = { ...PLAIN, link: true }
  const live = new LiveReply()
  let html: string[] = []
  for (let i = 1; i <= doc.length; i++) {
    const now = live.update(doc.slice(0, i), o)
    if (html.length > 3) assert.equal(now[0], html[0])
    html = now
  }
  assert.equal(html.join(''), replyHtml(doc, o, false))
  assert.match(html.join(''), /class="md-card"/)
})
