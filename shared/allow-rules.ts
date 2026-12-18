import { t } from './i18n.ts'

/**
 * 审批卡上的「这个对话里一直允许这类」（设计报告 Agent P0-3）：以前每次都要点「允许」，同一类命令一遍遍点。
 * 请求带一条规则键（这里生成），用户点了「一直允许」就记进对话的 grants，之后同一个对话里同类请求自动允许。
 *
 * 规则故意窄：命令按程序名（多子命令的工具带上子命令，git status 和 git push 不是一回事），
 * 文件按所在目录（含子目录），其他工具按工具名。重定向、子 shell、变量和删除、提权这类命令不给规则，每次都要人看一眼。
 * 用 `;`、`&&`、`||`、`|` 串起来的命令按段算（用户 2026-12-17：`p4 set …; p4 describe …` 这种卡以前没有「本对话不再询问」）：
 * 每段都有规则才给，规则键是各段的键用换行连起来；放行时每段各记一条，之后哪段单独出现、或换个组合，只要每段都放行过就不再问。
 * 提问、节点确认不走这里
 */

/** 这些工具的子命令差别大：规则带上第一个子命令 */
// 模块状态：常量，加载后不改
const SUBCOMMAND = new Set([
  'git',
  'npm',
  'pnpm',
  'yarn',
  'npx',
  'bun',
  'cargo',
  'go',
  'docker',
  'kubectl',
  'pip',
  'uv',
  'dotnet',
  'gradle',
  'mvn',
  // p4 describe 和 p4 submit / obliterate 差得太远，不能按程序名一起放行
  'p4',
  'svn',
])
/**
 * 删除、提权、改权限这类：再常用也每次都问。
 * 解释器和转手执行的（sh、xargs、eval…）也不给：按段放行后，`… | sh` 会把任意命令藏在前一段的输出里
 */
// 模块状态：常量，加载后不改
const NEVER = new Set([
  'rm',
  'rmdir',
  'del',
  'sudo',
  'su',
  'dd',
  'mkfs',
  'chmod',
  'chown',
  'shutdown',
  'reboot',
  'sh',
  'bash',
  'zsh',
  'pwsh',
  'powershell',
  'cmd',
  'eval',
  'exec',
  'source',
  '.',
  'xargs',
  'env',
  'timeout',
])

/** 复合规则键里各段之间的分隔（规则键本身不会有换行） */
const PART = '\n'

/** 一条规则键拆成各段（不是复合的就是它自己） */
export const ruleParts = (rule: string) => rule.split(PART).filter(Boolean)

/** 命令的规则键；不适合一直允许的返回空。串联、管道的命令每段都有规则才给，键是各段的键（去重）连起来 */
export function commandRule(cmd: string): string {
  const s = cmd.trim()
  if (!s || /[`$()<>]/.test(s)) return ''
  const parts = s.split(/\|\||&&|[;|\n]/).map((x) => x.trim())
  // 引号里的 `;`、`|` 不是分隔（git commit -m "a; b"）：拆不准就不给，照常问
  if (parts.length > 1 && /["']/.test(s)) return ''
  // 空段（`a;;b`、结尾的 `;`）不影响，单独的 & 是后台运行，照常问
  if (parts.some((x) => x.includes('&'))) return ''
  const rules = parts.filter(Boolean).map(singleRule)
  if (!rules.length || rules.some((r) => !r)) return ''
  return [...new Set(rules)].join(PART)
}

/** 一段命令的规则键 */
function singleRule(s: string): string {
  const words = s.split(/\s+/)
  // 开头的环境变量赋值（FOO=1 npm test）不算程序名
  let i = 0
  while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) i++
  const prog = words[i]?.split(/[\\/]/).pop()?.toLowerCase()
  if (!prog || NEVER.has(prog)) return ''
  if (!SUBCOMMAND.has(prog)) return `command:${prog}`
  // 子命令前面带全局选项（p4 -c x submit、git -C dir push）认不出子命令：不按程序名整个放行，照常问
  const sub = words[i + 1]
  return sub && !sub.startsWith('-') ? `command:${prog} ${sub}` : ''
}

/** 文件的规则键：所在目录（以 / 结尾，匹配时含子目录）；只有文件名时按文件本身 */
export function fileRule(file: string): string {
  const p = file.trim().replace(/\\/g, '/')
  if (!p) return ''
  const at = p.lastIndexOf('/')
  return `file:${at < 0 ? p : p.slice(0, at + 1)}`
}

export const toolRule = (name: string) => (name ? `tool:${name}` : '')

/** 请求的规则命中了对话里记下的哪一条：文件规则按目录前缀，其余要一模一样；复合的每段都要命中 */
export function ruleAllowed(rules: readonly string[], rule: string | undefined): boolean {
  if (!rule) return false
  const one = (x: string) => rules.some((r) => r === x || (r.startsWith('file:') && r.endsWith('/') && x.startsWith(r)))
  return ruleParts(rule).every(one)
}

/** 记下一条放行规则：复合的每段各记一条，已有的不重复 */
export const addRule = (rules: readonly string[], rule: string): string[] => [
  ...rules,
  ...ruleParts(rule).filter((x, i, a) => !rules.includes(x) && a.indexOf(x) === i),
]

/** 撤销一条放行规则：复合的每段都撤 */
export const removeRule = (rules: readonly string[], rule: string): string[] => {
  const drop = new Set([rule, ...ruleParts(rule)])
  return rules.filter((r) => !drop.has(r))
}

/** 规则给人看的说法：按钮「一直允许 …」、自动允许那一行 */
export function ruleText(rule: string): string {
  const parts = ruleParts(rule)
  if (parts.length > 1) return parts.map(ruleText).join(t('、'))
  const [kind, ...rest] = rule.split(':')
  const v = rest.join(':')
  if (kind === 'command') return t('命令 {cmd}', { cmd: v })
  if (kind === 'file') return v.endsWith('/') ? t('目录 {dir} 里的文件', { dir: v }) : t('文件 {file}', { file: v })
  // 门禁放行、插件操作一般带着 ruleLabel（requestRuleText 优先用它），这里是没给时的兜底
  if (kind === 'gate') return t('门禁 {name} 拦下的操作', { name: v })
  if (kind === 'plugin') return t('插件操作 {name}', { name: v })
  if (kind === 'workflow') return t('启动工作流')
  if (kind === 'push') return t('推送到远端并合并主干')
  if (kind === 'ctool') return t('自建工具 {name}', { name: v.replace(/^(project|global):/, '') })
  // Codex 沙箱外的额外权限（rpc/codex.ts）：network 是联网，其余是目录
  if (v.startsWith('sandbox:'))
    return t('越过沙箱：{what}', {
      what: v
        .slice(8)
        .split(',')
        .map((x) => (x === 'network' ? t('联网') : x))
        .join(t('、')),
    })
  return t('工具 {name}', { name: v })
}

/** 请求上的规则给人看的说法：带了 ruleLabel（插件确认）用它，否则按规则本身 */
export const requestRuleText = (req: { rule?: string; ruleLabel?: string }) =>
  req.ruleLabel?.trim() || (req.rule ? ruleText(req.rule) : '')

/** diff 最多带这么多行：审批卡只要让人看清改了什么，整份大文件不用全塞进任务记录 */
const DIFF_LINES = 300

const asLines = (s: string) => (s ? s.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n') : [])

/**
 * 改文件请求的差异（unified diff 文本，审批卡按行上色）：Claude Code 的 Edit / MultiEdit 给的是要替换的原文和新文，
 * Write 给的是整份新内容。只有替换的那几段，没有前后文和行号
 */
export function editDiff(file: string, edits: { old: string; new: string }[]): string {
  const out = [`--- a/${file}`, `+++ b/${file}`]
  for (const e of edits) {
    out.push('@@')
    for (const l of asLines(e.old)) out.push(`-${l}`)
    for (const l of asLines(e.new)) out.push(`+${l}`)
  }
  if (out.length <= DIFF_LINES) return out.join('\n')
  return [...out.slice(0, DIFF_LINES), t('…（还有 {n} 行没显示）', { n: out.length - DIFF_LINES })].join('\n')
}
