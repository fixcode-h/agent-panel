/**
 * 命令怎么切段、怎么取词：全面板只这一份（重构设计 2026-12-18 第 4.2 节）。
 * 以前切段有九处各写一遍，大多是一个不看引号的正则：`rg "A|B"` 会在引号里的 | 处切开，`git commit -m "a; b"` 被当成两条命令。
 * - splitTop：严格的。只在引号外的 &&、||、;、|、& 和换行处切，记下每段前面的连接符和位置；
 *   认不准的（反引号、$( )、heredoc、没配对的引号）返回 undefined，调用方按「不认识」处理（不放行、不改写）。
 * - shellParts：宽松的。只要各段的文字；认不准时退回不看引号的切法（守卫、钩子匹配这类「宁可多切」的用它）。
 * 哪些程序是解释器、哪些是删除、哪些只读，登记在 ./traits/，不在用的地方各列一份名单
 */

export interface ShellPart {
  text: string
  /** 这一段前面的连接符；第一段为空 */
  op: '' | '&&' | '||' | ';' | '|' | '&' | '\n'
  /** 这一段（去掉首尾空白后）在原命令里的起止位置：逐段原地改写时按它换 */
  start: number
  end: number
}

export function splitTop(command: string): ShellPart[] | undefined {
  if (/`|\$\(|<</.test(command)) return undefined
  const parts: ShellPart[] = []
  let cur = ''
  let op: ShellPart['op'] = ''
  let quote = ''
  let from = 0
  const push = (next: ShellPart['op'], at: number, width: number) => {
    const lead = cur.length - cur.trimStart().length
    const text = cur.trim()
    parts.push({ text, op, start: from + lead, end: from + lead + text.length })
    cur = ''
    op = next
    from = at + width
  }
  for (let i = 0; i < command.length; i++) {
    const c = command[i]
    if (quote) {
      if (c === quote) quote = ''
      else if (c === '\\' && quote === '"') cur += c + (command[++i] ?? '')
      if (c === '\\' && quote === '"') continue
      cur += c
      continue
    }
    if (c === '"' || c === "'") quote = c
    else if (c === '\\') {
      cur += c + (command[++i] ?? '')
      continue
    } else if ((c === '&' || c === '|') && command[i + 1] === c) {
      push(c === '&' ? '&&' : '||', i, 2)
      i++
      continue
    } else if (c === '>' && command[i + 1] === '&') {
      // 2>&1 这类重定向不是连接符
      cur += '>&'
      i++
      continue
    } else if (c === ';' || c === '|' || c === '&' || c === '\n') {
      push(c, i, 1)
      continue
    }
    cur += c
  }
  if (quote) return undefined
  push('', command.length, 0)
  return parts.filter((p) => p.text)
}

/** 不看引号的切法：引号里的 `;`、`|` 也切。只有「宁可多看几段」的地方用（见 shellParts 的 wide） */
const looseParts = (command: string) =>
  command
    .split(/&&|\|\||;|\||\n/)
    .map((x) => x.trim())
    .filter(Boolean)

/**
 * 各段的文字。认不准（见 splitTop）时退回不看引号的切法。
 * wide：两种切法的段都要（去重）。拦危险操作的守卫用：`find . -exec sh -c "…; rm -rf ~" \\;`、`ssh host "…; git push -f"`
 * 把命令藏在引号里交给别的程序跑，只按引号切就看不到里面那一段；多出来的段只会让守卫多看几眼，不会漏
 */
export function shellParts(command: string, wide = false): string[] {
  const strict = splitTop(command)?.map((p) => p.text)
  if (!strict) return looseParts(command)
  if (!wide) return strict
  return [...new Set([...strict, ...looseParts(command)])]
}

/** 一段命令按空白切成词：引号里的空白不切，引号本身去掉（`-m "a b"` 是两个词）。没配对的引号按到结尾算 */
export function shellWords(text: string): string[] {
  const words: string[] = []
  let cur = ''
  let has = false
  let quote = ''
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      if (c === quote) quote = ''
      else cur += c
      continue
    }
    if (c === '"' || c === "'") {
      quote = c
      has = true
    } else if (/\s/.test(c)) {
      if (cur || has) words.push(cur)
      cur = ''
      has = false
    } else cur += c
  }
  if (cur || has) words.push(cur)
  return words
}

/** 开头的环境变量赋值（FOO=1 npm test）不算程序名：返回第一个不是赋值的词的位置 */
export function skipEnv(words: readonly string[]): number {
  let i = 0
  while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) i++
  return i
}

/** 程序名：去掉引号、目录和 Windows 的可执行后缀，小写（`"C:\\Tools\\P4.EXE"` → p4） */
export function programName(word: string | undefined): string {
  return (word ?? '')
    .replace(/^["']+|["']+$/g, '')
    .replaceAll('\\', '/')
    .split('/')
    .pop()!
    .toLowerCase()
    .replace(/\.(exe|cmd|bat|com)$/, '')
}

/**
 * 把引号里的字面文字去掉，只留引号外的部分：判断「有没有重定向、变量、子表达式」时，引号里的 `>`、`(`、`~` 不算
 * （`Write-Output '--- p4 opened (all) ---'` 以前因为括号整条不给放行规则）。
 * 单引号里是纯字面，整段去掉；双引号里 `$变量`、反引号仍会展开，留下，其余去掉。
 * 没配对的引号按到结尾算（splitTop 会认不准、调用方本来就不放行）
 */
export function blankQuoted(text: string): string {
  let out = ''
  let quote = ''
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      // 双引号里的 \" 在 bash 里不是结束、在 PowerShell 里是（`"C:\dir\"`），认不准哪边：整条原样返回，什么都不藏
      if (quote === '"' && c === '\\' && text[i + 1] === '"') return text
      if (c === quote) {
        quote = ''
        out += c
      } else if (quote === '"' && c === '`') out += c
      else if (quote === '"' && c === '$') {
        // 变量名一起留下（`"$p"` 还是 `$p`），调用方才分得清是普通变量还是 `$(`
        let j = i + 1
        while (j < text.length && /[\w{}:(]/.test(text[j]) && text[j] !== quote) j++
        out += text.slice(i, j)
        i = j - 1
      }
      continue
    }
    if (c === '"' || c === "'") quote = c
    out += c
  }
  return out
}
