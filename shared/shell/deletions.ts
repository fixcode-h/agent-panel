/**
 * 一条命令在删什么：rm、rd /s、del、Remove-Item、find -delete、robocopy /MIR、git rm、p4 delete……各写法只在这里认一次。
 * 授权卡（./risky.ts）只看「是不是在删」，危险命令守卫看删的范围，删文档守卫看删了哪些路径（server/hooks/）
 */
import { listedWhole, topOnly, type ShellCommand } from './commands.ts'
import { hasTrait } from './traits/index.ts'

export interface Deletion {
  /** 要删的路径，照原文（变量不展开）；看不出来的（从输入来的、find 带筛选的）为空 */
  targets: string[]
  /** 只删里面符合条件的（`Remove-Item x -Include *.log`），不是整个删 */
  partial?: true
  /** 连目录里的东西一起删 */
  recursive: boolean
  /** 经版本管理删的（git rm、p4 delete）：找得回来，只有删文档守卫要看 */
  vcs?: true
}

/** 经版本管理删文件的子命令 */
// 模块状态：常量，加载后不改
const VCS_DELETE: Record<string, RegExp> = {
  git: /^rm$/,
  p4: /^delete$/,
  svn: /^(delete|del|remove|rm)$/,
}

/** cmd 的开关：`/s`、`/q`、连写的 `/s/q`、`/a:h`。当成路径的 `/x/y` 不会只由这几个字母组成 */
const CMD_SWITCH = /^(\/[sqfpa](:[\w-]*)?)+$/i
/** rm 的短选项（可以连写）；别的 `-xxx` 按 PowerShell 的参数名看 */
const RM_FLAGS = /^-[rRfivdIPx]+$/
/** PowerShell 里带一个值、值不是要删的东西的参数（`-ErrorAction SilentlyContinue`、`-Exclude *.md`） */
const PS_VALUE = /^-(ea|ev|wa|wv|ov|ob|error\w+|warning\w+|information\w+|out\w+|exc\w*|stream|credential|p4client)$/i
/** PowerShell 用冒号连着写的参数：`-Path:G:\x`、`-Recurse:$true`、`-Confirm:$false` */
const PS_COLON = /^(-[a-z]+):(.*)$/i
/** 只删目录里符合条件的那些：不是删整个目录 */
const PS_FILTER = /^-(i(n\w*)?|fil\w*)$/i

/** `$_`、`{}`：前面管道、xargs、find 交过来的那一个 */
const EACH = /^(\$(_|PSItem)(\.\w+)*|\{\})$/i

const split = (a: string) =>
  a.includes(',')
    ? a
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean)
    : [a]

/** 目录里的全部：`x` → `x/*` */
const allIn = (dir: string) => `${dir.replace(/[\\/]$/, '') || dir}/*`

/** 前面列出来的整个目录（`Get-ChildItem x | Remove-Item`、`find . | xargs rm`、`find . -exec rm {} +`）：删的是目录里的全部 */
function fromList(c: ShellCommand): Deletion {
  const all = c.from && listedWhole(c.from)
  const deep = c.from?.prog === 'find' ? !topOnly(c.from) : !!c.from?.args.some((a) => /^-re?c?/i.test(a))
  return { targets: (all ?? []).map(allIn), recursive: !!all && deep }
}

function plain(c: ShellCommand): Deletion | undefined {
  const targets: string[] = []
  let recursive = false
  const o: { partial?: true } = {}
  const cmdStyle = /^(rd|rmdir|del|erase)$/.test(c.prog)
  const args = c.args.flatMap((a) => {
    const m = PS_COLON.exec(a)
    return m ? (/^\$false$/i.test(m[2]) ? [] : /^(\$true)?$/i.test(m[2]) ? [m[1]] : [m[1], m[2]]) : [a]
  })
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (cmdStyle && CMD_SWITCH.test(a)) recursive ||= /\/s/i.test(a)
    else if (a === '--') {
      targets.push(...args.slice(i + 1))
      break
    } else if (RM_FLAGS.test(a)) recursive ||= /r/i.test(a)
    else if (/^(--recursive|-re(c\w*)?)$/i.test(a)) recursive = true
    else if (PS_FILTER.test(a)) {
      o.partial = true
      i++
    } else if (PS_VALUE.test(a)) i++
    else if (!a.startsWith('-')) targets.push(...split(a))
  }
  if (!targets.length || targets.every((x) => EACH.test(x))) {
    // `rm`、`rm --help` 什么也不删
    if (!targets.length && !c.more) return undefined
    const list = fromList(c)
    return { targets: list.targets, recursive: list.recursive || (recursive && !!list.targets.length), ...o }
  }
  return { targets, recursive, ...o }
}

/** 这条命令在删什么；不是删除返回 undefined */
export function deletionOf(c: ShellCommand): Deletion | undefined {
  if (hasTrait(c.prog, 'delete')) return plain(c)
  // 写成目录里的全部：`cd dist && find . -delete` 清的是 dist，不能和直接写 `.` 一样一律当成删整个目录
  if (c.prog === 'find' && c.args.includes('-delete'))
    return { targets: (listedWhole(c) ?? []).map(allIn), recursive: !topOnly(c) }
  // /MIR、/PURGE：目标目录里多出来的全删掉
  if (c.prog === 'robocopy' && c.args.some((a) => /^\/(mir|purge)$/i.test(a)))
    return { targets: c.args.filter((a) => !/^\/\w+(:|$)/.test(a)).slice(1, 2), recursive: true }
  if (c.sub && VCS_DELETE[c.prog]?.test(c.sub.sub))
    return { targets: c.sub.args.filter((a) => !a.startsWith('-')), recursive: true, vcs: true }
  return undefined
}
