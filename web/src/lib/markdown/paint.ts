/**
 * 把渲染好的 Markdown 放到页面上（Markdown.tsx 用）。
 *
 * 流式输出时每 200ms 来一次新的 HTML，整段换掉的话用户选中的文字、代码块上点过的「折行」都没了，
 * 整条回复也要重新排版。所以从第一处不同的块开始改，前面的节点不动；要改的块也只改变了的那几个节点，
 * 正在变长的一段话是往原来的文字后面接。写完换成最终版（代码高亮、HTML 卡片）时同样只换不一样的地方。
 *
 * 比的是「上一次的 HTML」和「这一次的 HTML」，不拿页面上的节点比：页面自己会往上面加标记
 * （折行、工具条位置），这些不是回复变了，要留着
 */

/** live 是正在写的回复：一块一条（reply-html.ts 的 LiveReply）；写完的是整段一个字符串 */
export type MdHtml = string | string[]

/** 页面上现在画的是什么；nodes 是每块占几个顶层节点（只有 live 时有） */
export interface Painted {
  html: MdHtml
  nodes: number[]
}

function parse(html: string) {
  const box = document.createElement('template')
  box.innerHTML = html
  return [...box.content.childNodes]
}

const copy = (n: Node) => document.importNode(n, true)
const nameAndText = (n: Node) => `${n.nodeName} ${n.textContent}`

/** 两边个数不一样时往后找几个认出同一个节点：写完时多出一张 HTML 卡片，后面的段落不用全部重画 */
const LOOK_AHEAD = 8

function syncAttrs(at: Element, was: Element, next: Element) {
  for (const { name, value } of next.attributes) if (was.getAttribute(name) !== value) at.setAttribute(name, value)
  for (const { name } of was.attributes) if (!next.hasAttribute(name)) at.removeAttribute(name)
}

function syncNode(at: ChildNode, was: Node, next: Node) {
  if (was.isEqualNode(next)) return
  if (at.nodeName !== next.nodeName || was.nodeName !== next.nodeName) return at.replaceWith(copy(next))
  if (at instanceof Text && next instanceof Text) {
    // 往后接而不是整个换：选区落在这段文字里时还在原处
    if (at.data === was.textContent && next.data.startsWith(at.data)) at.appendData(next.data.slice(at.length))
    else at.data = next.data
    return
  }
  if (!(at instanceof Element && was instanceof Element && next instanceof Element)) return at.replaceWith(copy(next))
  // 页面自己改过里面的节点，对不上了：整个换
  if (at.childNodes.length !== was.childNodes.length) return at.replaceWith(copy(next))
  syncAttrs(at, was, next)
  syncNodes(at, [...at.childNodes], [...was.childNodes], [...next.childNodes])
}

/** at 是 parent 下面连着的几个节点，内容和 was 一样（was 是没被页面动过的一份）；改成和 next 一样 */
function syncNodes(parent: Element, at: ChildNode[], was: Node[], next: Node[]) {
  const end = at.at(-1)?.nextSibling ?? null
  const byIndex = was.length === next.length
  let i = 0
  for (let j = 0; j < next.length; j++) {
    if (!byIndex && i < was.length && !was[i].isEqualNode(next[j])) {
      const same = (x: Node, y: Node | undefined) => !!y && nameAndText(x) === nameAndText(y)
      const gone = was.slice(i, i + LOOK_AHEAD).findIndex((x) => same(x, next[j]))
      if (gone > 0) for (const stop = i + gone; i < stop; i++) at[i].remove()
      else if (gone < 0 && next.slice(j + 1, j + 1 + LOOK_AHEAD).some((x) => same(x, was[i]))) {
        parent.insertBefore(copy(next[j]), at[i])
        continue
      }
    }
    if (i < was.length) syncNode(at[i], was[i], next[j])
    else parent.insertBefore(copy(next[j]), end)
    i++
  }
  for (; i < was.length; i++) at[i].remove()
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)

/** 把页面从 was 改成 html；was 为 null 是第一次画。返回的记下来，下一次给进来 */
export function paintMd(root: HTMLElement, was: Painted | null, html: MdHtml): Painted {
  if (was?.html === html) return was
  // 上一次不是流式输出的，页面在上面排过序、画过图、挂过卡片，不去对，整段换
  const old = Array.isArray(was?.html) && sum(was.nodes) === root.childNodes.length ? was.html : null
  if (typeof html === 'string') {
    if (old) syncNodes(root, [...root.childNodes], old.flatMap(parse), parse(html))
    else root.innerHTML = html
    return { html, nodes: [] }
  }
  if (!old) root.replaceChildren()
  const nodes = old ? was!.nodes : []
  let same = 0
  while (same < html.length && same < nodes.length && old![same] === html[same]) same++
  const kept = nodes.slice(0, same)
  const at = [...root.childNodes].slice(sum(kept))
  const counts = html.slice(same).map((block, k) => {
    const next = parse(block)
    const wasNodes = old?.[same + k] === undefined ? [] : parse(old[same + k])
    if (wasNodes.length) syncNodes(root, at.splice(0, wasNodes.length), wasNodes, next)
    else for (const n of next) root.insertBefore(copy(n), at[0] ?? null)
    return next.length
  })
  for (const n of at) n.remove()
  return { html, nodes: [...kept, ...counts] }
}
