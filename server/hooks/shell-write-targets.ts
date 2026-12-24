import { commandsOf, type ShellCommand } from '../../shared/shell/commands.ts'
import type { Sub } from '../../shared/shell/subcommands.ts'
import { p4Unesc } from '../vcs/p4-path.ts'
import { dirsAt, resolveSearchPath } from './shell-dirs.ts'

/**
 * 命令行里要改的版本管理文件（给 P4 改前签出钩子用）：Edit 类工具以外，Agent 也常在命令行里改文件——
 * 2026-11-26 复盘 P0-1：Agent 用 python/openpyxl 改 xlsx、再自己 `p4 edit`，钩子只看 Edit 类工具，
 * 「库里新了两版、别人还开着」的表格照改了。这里认两种写法：
 * - `p4 edit / open <文件…>`：Agent 自己签出，说明马上要改；
 * - 命令里点名了没法合并的资源文件（表格、UE 资源、图片…），并且带着写文件的动作（`.save(`、复制、移动、写出）；
 *   复制的来源只是读，不算：替它签出会占着独占锁，别人就改不了了。
 * 只认得出写法的；认不出的（读一下就算的）不管，宁可漏不错拦。
 */

/** 没法合并、改错了只能二选一的文件：命令行里点名它们又带写动作时按「要改」算 */
const BINARY_EXT = 'xlsx|xlsm|xls|uasset|umap|png|jpg|jpeg|tga|psd|fbx|docx|pptx|pdf'
/** 路径里的字：表格、资源常用中文名；$ 留着，好认出里面带变量、看不出是哪个文件的 */
const NAME = '\\p{L}\\p{N}_./\\\\:@~%$\\-'
/**
 * 一串路径字符只从开头认一次：少了前面那个 (?<!…)，从中间每个位置都会重新找一遍，命令里有一大段连着的字符（内嵌的 hex）时
 * 200 KB 要算几十秒，面板和钩子都卡死。前面是 } ) * ? 的开头看不出来（`${dir}/a.xlsx`）；后面还有一截后缀的（a.xlsx.bak）是另一个文件
 */
const BINARY_PATH = new RegExp(
  `(?<![${NAME}})*?])[${NAME}]*[\\p{L}\\p{N}_-]\\.(?:${BINARY_EXT})(?![\\p{L}\\p{N}_]|\\.\\w)`,
  'giu',
)
/** 引号里带空格的整个是一个路径 */
const QUOTED = new RegExp(`(["'])([^"'\\n()=,;<>|&]{1,400}?\\.(?:${BINARY_EXT}))\\1`, 'gi')
/** 写文件的动作：python 的 .save( / to_excel(、shell 的复制移动、PowerShell 的写出 */
const WRITES =
  /\.save\s*\(|\bsave_workbook\b|\.to_excel\s*\(|\bshutil\.(?:copy|move)|\b(?:cp|mv|copy|move|Copy-Item|Move-Item|Set-Content|Out-File)\b/i

/** p4 子命令后面的参数里，这些开关带一个值（-c 123），值不是文件 */
// 模块状态：常量，加载后不改
const P4_VALUE_FLAGS = new Set(['-c', '-t', '-C', '-p', '-u', '-P', '-H'])

/** `p4 edit|open [开关] 文件…` 里的文件 */
function p4EditFiles({ sub, args }: Sub): string[] {
  if (!/^(edit|open)$/.test(sub)) return []
  const out: string[] = []
  for (let j = 0; j < args.length; j++) {
    const a = args[j]
    if (a.startsWith('-')) {
      if (P4_VALUE_FLAGS.has(a)) j++
      continue
    }
    // depot 路径（//depot/...）和通配符交给 P4 自己，不归钩子算；带变量的看不出是哪个文件
    if (a.startsWith('//') || /[*?$`]|\.\.\./.test(a)) continue
    // p4 的参数里 %40 是文件名里的 @：换回磁盘上的名字
    out.push(p4Unesc(a))
  }
  return out
}

/** 复制：来源只是读 */
export const COPIES = /^(cp|copy|copy-item|cpi)$/
/** 去处写在前面的 */
const COPY_TO = /^(-t|--target-directory|-dest\w*)$/i
/** 带一个值、值不是文件的 */
const COPY_VALUE = /^-(ea|ev|error\w+|filter|include|exclude|s|suffix)$/i

/** 复制、移动、改名从哪到哪，照原文；去处平常是最后一个参数 */
export function copyArgs(args: string[]): { from: string[]; to?: string } {
  const from: string[] = []
  let to = args.map((a) => /^--target-directory=(.+)/.exec(a)?.[1]).find(Boolean)
  for (let i = 0; i < args.length; i++) {
    if (COPY_TO.test(args[i])) to = args[++i]
    else if (COPY_VALUE.test(args[i])) i++
    else if (!args[i].startsWith('-')) from.push(args[i])
  }
  return to === undefined ? { from: from.slice(0, -1), to: from.length > 1 ? from.at(-1) : undefined } : { from, to }
}

/** 一段文字里点名的资源文件，写了几次就有几个 */
function assetsIn(text: string): string[] {
  const out: string[] = []
  const rest = text.replace(QUOTED, (all, _q, p: string) => {
    if (!/\s/.test(p) || new RegExp(`\\.(?:${BINARY_EXT})\\s`, 'i').test(p)) return all
    out.push(p)
    return ' '
  })
  for (const m of rest.matchAll(BINARY_PATH)) out.push(m[0].replace(/^[\\/]+(?=[A-Za-z]:)/, ''))
  return out.filter((p) => !/^(?:https?|ftp):|\$|%[^%\\/]+%/i.test(p))
}

/** 命令里写的路径落在哪；前面 cd 去了哪看不出来（`cd "$X"`）时只认绝对路径，猜错了会签出别的文件 */
function pathAt(cwd: string, c: ShellCommand | undefined, p: string): string[] {
  if (!c) return [resolveSearchPath(cwd, p)]
  if (c.cds.some((d) => !d.to) && resolveSearchPath('/a', p) !== resolveSearchPath('/b', p)) return []
  return [resolveSearchPath(dirsAt(cwd, c).at(-1)!, p)]
}

export interface ShellWrites {
  /** 点名了要写的资源文件（绝对路径） */
  files: string[]
  /** Agent 自己 `p4 edit` / `p4 open` 的：签进哪个 changelist 由它定，不能抢在前面签 */
  own: string[]
}

/** 命令里要改的文件。cwd 是命令开始跑的目录，命令里换过目录的跟着算 */
export function shellWrites(command: string, cwd: string): ShellWrites {
  const cmds = commandsOf(command)
  const own = cmds.flatMap((c) =>
    c.prog === 'p4' && c.sub ? p4EditFiles(c.sub).flatMap((p) => pathAt(cwd, c, p)) : [],
  )
  const files = new Set<string>()
  if (WRITES.test(command)) {
    const seen = new Set<string>()
    for (const c of cmds) {
      const names = assetsIn(c.input ? `${c.text}\n${c.input}` : c.text)
      for (const p of names) seen.add(p)
      // p4 自己的命令：edit / open 的在 own 里，别的不写文件内容
      if (c.prog === 'p4') continue
      for (const src of COPIES.test(c.prog) ? copyArgs(c.args).from : []) {
        const at = names.indexOf(src)
        if (at >= 0) names.splice(at, 1)
      }
      for (const p of names) for (const f of pathAt(cwd, c, p)) files.add(f)
    }
    // 不在哪一句命令里的（`for f in a.xlsx b.xlsx; do …`）：按最后换到的目录算
    for (const p of assetsIn(command)) if (!seen.has(p)) for (const f of pathAt(cwd, cmds.at(-1), p)) files.add(f)
  }
  for (const f of own) files.delete(f)
  return { files: [...files], own: [...new Set(own)] }
}

/** 两种都要的（改之前留底） */
export function shellWriteTargets(command: string, cwd: string): string[] {
  const { files, own } = shellWrites(command, cwd)
  return [...own, ...files]
}

/** 会让已经打开的文件变样的 p4 命令：删除、改名、取消、提交……跑过以后「这个文件打开过了」的记忆不算数，再改要重新问 */
export const p4Reshuffles = (command: string) =>
  commandsOf(command).some(
    (x) => x.prog === 'p4' && /^(delete|move|rename|revert|submit|reconcile|rec|clean|sync)$/.test(x.sub?.sub ?? ''),
  )

/** p4 输出里说「本地不是最新」「别人也打开着」的文件（工具后兜底：钩子之前没拦到时补一句） */
export function p4ConflictLines(output: string): string[] {
  return output
    .split(/\r?\n/)
    .filter((l) => /must sync\/resolve|also opened by|exclusive file already opened/i.test(l))
    .map((l) => l.trim())
    .slice(0, 8)
}
