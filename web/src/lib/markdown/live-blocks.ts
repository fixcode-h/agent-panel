/**
 * 流式输出中的 Markdown 按顶层块增量画：已经写完的块只解析、渲染一次，每次推送只重算最后还没写完的那一小段。
 * 以前每 200ms 把整条回复从头解析一遍、整段换掉，回复越长越卡，用户选中的文字也跟着没了。
 *
 * 块写没写完按「后面的字还会不会改变它」判：列表隔着空行还能续、段落下面一行 --- 会变成标题、
 * 表格要等第二行才认得出来，所以只在空行处切，而且空行后面要已经有完整的两行。
 * 要看到后文才定得下来的写法（引用式链接的地址写在最后、标题跨过公式）这里先照现有的画，
 * 写完后整段渲染一次（reply-html.ts 的 replyHtml）时纠正
 */
import type { Token, TokensList } from 'marked'
import { lexBlocks } from '@/lib/workflow-doc'
import { widenDocFences } from './doc-block'

/** 开了头、还没写到结尾的公式块（$$、\[）：结尾写出来时，中间隔着空行的几段会一起变成一个公式 */
const MATH_OPEN = /^[ \t]*(?:\$\$|\\\[)/m
/** 等公式结尾最多等这么多字：正文里单独的 $$（讲 shell 变量之类）一直等不到，不能让后面都不定稿 */
const MATH_WAIT = 4000

const newlines = (s: string) => s.split('\n').length - 1

/**
 * 前面几块已经定稿、后面再写什么都不会变（返回块数）。
 * tokens 是还没定稿的那一段切出来的块
 */
export function settledBlocks(tokens: Token[]) {
  let settled = 0
  /** 从这一块开头到最后有几个换行 */
  let after = 0
  for (let k = tokens.length - 1; k > 0 && !settled; k--) {
    after += newlines(tokens[k].raw)
    const prev = tokens[k - 1]
    // 链接定义后面缩进的一行按不按代码算，marked 要看前一块是不是定义，不能从中间切开
    if (after < 2 || tokens[k].type === 'space' || prev.type === 'def') continue
    if (/\n[ \t]*\n$/.test((tokens[k - 2]?.raw ?? '') + prev.raw)) settled = k
  }
  let size = 0
  for (let k = tokens.length - 1; k >= 0; k--) {
    size += tokens[k].raw.length
    if (size > MATH_WAIT) break
    // 开头那行没等到结尾时按段落（下一行正好是 === 时按标题）认
    if (k < settled && /^(paragraph|heading)$/.test(tokens[k].type) && MATH_OPEN.test(tokens[k].raw)) settled = k
  }
  return settled
}

/** 第 n 行从哪个字开始 */
function lineAt(s: string, n: number) {
  let at = 0
  while (n-- > 0) at = s.indexOf('\n', at) + 1
  return at
}

/** 一段正在写的 Markdown：记着已经定稿的部分，每次给它到目前为止的全文 */
export class LiveBlocks {
  /** 已经定稿的原文和它们的 HTML，一块一条 */
  private done = ''
  private html: string[] = []
  private links: TokensList['links'] = {}

  /**
   * 返回各块的 HTML；和上次一样的块是同一个字符串。
   * 组件渲染时调用，结果只取决于 text 和 render：前面写过的变了（整段换了内容）就从头来；render 换了由调用方换一个新的
   */
  update(text: string, render: (tokens: Token[]) => string): string[] {
    const all = text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text
    if (!all.startsWith(this.done)) {
      this.done = ''
      this.html = []
      this.links = {}
    }
    const rest = all.slice(this.done.length)
    // 加长围栏会改字数、不改行数，所以下面按行数找回原文里的位置
    const src = widenDocFences(rest, true)
    const tokens = lexBlocks(src, this.links)
    const html = tokens.map((x) => (x.type === 'space' || x.type === 'def' ? '' : render([x])))
    const settled = settledBlocks(tokens)
    const raw = tokens
      .slice(0, settled)
      .map((x) => x.raw)
      .join('')
    // 块的原文接起来就是全文；万一 marked 改了这一条，宁可不定稿也不能切错地方
    if (settled && src.startsWith(raw)) {
      this.done += rest.slice(0, lineAt(rest, newlines(raw)))
      this.html = [...this.html, ...html.splice(0, settled).filter(Boolean)]
      for (const x of tokens.slice(0, settled))
        if (x.type === 'def') this.links[x.tag] ??= { href: x.href, title: x.title }
    }
    return [...this.html, ...html.filter(Boolean)]
  }
}
