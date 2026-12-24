/**
 * 项目 AGENTS.md 里那一段指路（ADR 0115）的写法：拼内容、写上、撤掉。只动自己的两个标记之间，撤掉后和写之前逐字相同。
 *
 * 没有账本可记（文件跟着仓库走，写的和撤的常常不是同一台电脑），要还原的两件事都记在文件里：
 * 原文有没有结尾换行，看这一段后面有没有换行；文件是不是面板新建的，看里面是不是只有这一段加一个换行
 */
import { cutRange, newlineOf } from './cut.ts'

const START_KEY = '<!-- agent-panel:tools:start'
export const GUIDE_START = `${START_KEY} 由 Agent 面板写入，在项目设置「能力」页更新或撤掉，不要手改这一段 -->`
export const GUIDE_END = '<!-- agent-panel:tools:end -->'

/** 项目里有什么：只看项目自己的文件，不看这台电脑装了什么，不然组里每个人看到的「该写什么」都不一样 */
export interface GuideFacts {
  /** 有 .uproject */
  ue: boolean
  /** 有 .lua */
  lua: boolean
  /** 归 P4 管 */
  p4: boolean
}

/** 这个项目要写的内容，不含标记行；没什么可指的为空。给 Agent 看的，不翻译；不带本机路径（会提交给整个组） */
export function guideText(f: GuideFacts): string {
  const lines: string[] = []
  if (f.ue)
    lines.push(
      '- 找 C++（类、函数、宏在哪，谁在用）：用 UEToVS 的 `search_symbols`、`find_references`；没有就用自带的搜索，跳过 `Intermediate`、`Binaries`、`Saved`。',
    )
  if (f.lua) lines.push('- 找 Lua（声明、引用、一个文件里有什么）：用 EmmyLua 的 `lua_code`；没有就用自带的搜索。')
  if (f.ue)
    lines.push(
      '- 看运行中的 UE、改蓝图和资源：用 `ue_` 开头的工具，不要直接改 `.uasset`、`.umap`。没有这些工具说明 Agent 面板没开，或者没把 UE 工具挂载给你：告诉用户，别想办法绕过去。',
      '- 编译：用 `project_build`，它和别的对话排同一个队，不会撞在一起；没有就请用户在 VS 里编。',
    )
  if (f.p4)
    lines.push(
      '- 改 P4 里的文件之前先签出（`p4 edit`，新文件 `p4 add`）；这台电脑挂了面板的自动保护时会替你做，不用再签一次。',
    )
  if (f.ue) lines.push('- GameTest（`ue_gametest`）只在用户明确要求时才跑，不要自己拿它验证改动。')
  if (!lines.length) return ''
  return [
    '## 在这个项目里，什么事用什么工具',
    '',
    '下面点名的工具，你的工具清单里有就用；没有就照后面说的办。',
    '',
    ...lines,
  ].join('\n')
}

interface Span {
  from: number
  to: number
}

const all = (text: string, key: string) => {
  const out: number[] = []
  for (let i = text.indexOf(key); i >= 0; i = text.indexOf(key, i + key.length)) out.push(i)
  return out
}

/** 这一段在哪；没有为 undefined，认不准（少了一头、不止一段）为 'broken' */
function spanOf(text: string): Span | 'broken' | undefined {
  const starts = all(text, START_KEY)
  const ends = all(text, GUIDE_END)
  if (!starts.length && !ends.length) return undefined
  if (starts.length !== 1 || ends.length !== 1 || ends[0] < starts[0]) return 'broken'
  return { from: starts[0], to: ends[0] + GUIDE_END.length }
}

const blockOf = (body: string) => `${GUIDE_START}\n${body}\n${GUIDE_END}`

/** broken 是标记被改坏了：不知道哪些是面板写的，只能请用户自己删 */
export type GuideState = 'none' | 'ours' | 'changed' | 'broken'

/** 文件里现在的情况；body 是现在要写的内容 */
export function guideState(text: string, body: string): GuideState {
  const at = spanOf(text)
  if (at === undefined || at === 'broken') return at ?? 'none'
  return text.slice(at.from, at.to).replaceAll('\r\n', '\n') === blockOf(body) ? 'ours' : 'changed'
}

/** 写上或换成新的；text 为 undefined 是还没有这个文件。标记坏了返回 undefined */
export function putGuide(text: string | undefined, body: string): string | undefined {
  if (text === undefined) return `${blockOf(body)}\n`
  const nl = newlineOf(text)
  const own = blockOf(body).replaceAll('\n', nl)
  const at = spanOf(text)
  if (at === 'broken') return undefined
  if (at) return text.slice(0, at.from) + own + text.slice(at.to)
  if (!text) return own
  // 原文有结尾换行的空一行、自己也带上结尾换行；没有的多补一个、自己也不带，撤的时候照这个认
  return text.endsWith('\n') ? `${text}${nl}${own}${nl}` : `${text}${nl}${nl}${own}`
}

/** 撤掉；整个文件只有这一段、是面板新建的，返回 text 为 undefined（删掉文件）。标记坏了、没有这一段返回空 */
export function cutGuide(text: string): { text: string | undefined } | undefined {
  const at = spanOf(text)
  if (!at || at === 'broken') return undefined
  const tail = /^\r?\n/.exec(text.slice(at.to))?.[0] ?? ''
  if (at.from === 0 && tail && at.to + tail.length === text.length) return { text: undefined }
  return { text: cutRange(text, at.from, at.to + tail.length, tail ? 1 : 2) }
}

/** 文件里还留着没解决的合并冲突（Git 或 P4 的写法）：这时候写进去，解决冲突时多半会丢掉或重复 */
export const hasConflict = (text: string) =>
  (/^<{7} /m.test(text) && /^>{7} /m.test(text)) || (/^>>>> ORIGINAL /m.test(text) && /^<<<<\s*$/m.test(text))

/** 说明文件里有没有把 rel（相对这份说明文件，/ 分隔）并进来；syntax 是 CLI 定义的 globalDocImport。代码块里写着的不算 */
export function importsDoc(text: string, syntax: string, rel: string): boolean {
  const plain = text.replace(/^(```|~~~)[\s\S]*?^\1/gm, '').replace(/`[^`\n]*`/g, '')
  return [rel, `./${rel}`].some((p) => {
    const at = plain.split(syntax.replace('{path}', () => p))
    // 前后都是空白或行首行尾才是导入（@AGENTS.md.bak、foo@AGENTS.md 都不是；紧跟着标点的它也读不到）
    return at.some((s, i) => i > 0 && /(^|\s)$/.test(at[i - 1]) && /^(\s|$)/.test(s))
  })
}
