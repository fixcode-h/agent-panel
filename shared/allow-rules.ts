import { t } from './i18n.ts'

/**
 * 审批卡上的「本对话不再询问」（设计报告 Agent P0-3）：请求带一条规则键（这里生成），用户勾了就记进对话的 grants，
 * 之后同一个对话里同类请求自动允许。文件按所在目录（含子目录），其他工具按工具名。
 *
 * 命令不再分程序（用户 2026-12-21：「命令勾选就表示当前会话的所有命令不再弹窗」）：以前按程序 + 子命令、串联命令按段记，
 * 带变量、重定向、删除的不给勾选框，结果 for 循环、PowerShell 的查询每次都弹、还没有勾选框。现在每张命令卡都有勾选框，
 * 勾上就是这个对话里所有命令都不再问。删库、泄露凭据这类由危险命令守卫、凭据守卫另外拦（gate:*，默认每次都问）。
 * 复合规则键（换行连起来的几段）是旧版记下的，读的时候照旧按段认。提问、节点确认不走这里
 */

/** 复合规则键里各段之间的分隔（规则键本身不会有换行） */
const PART = '\n'

/** 一条规则键拆成各段（不是复合的就是它自己） */
export const ruleParts = (rule: string) => rule.split(PART).filter(Boolean)

/** 所有命令的规则键 */
export const ALL_COMMANDS = 'command:*'

/** 命令的规则键：不管是什么命令都是「所有命令」这一类；空命令不给 */
export const commandRule = (cmd: string): string => (cmd.trim() ? ALL_COMMANDS : '')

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
  if (rule === ALL_COMMANDS) return t('所有命令')
  if (kind === 'command') return t('命令 {cmd}', { cmd: v })
  if (kind === 'file') return v.endsWith('/') ? t('目录 {dir} 里的文件', { dir: v }) : t('文件 {file}', { file: v })
  // 门禁放行、插件操作一般带着 ruleLabel（requestRuleText 优先用它），这里是没给时的兜底
  if (kind === 'gate') return t('门禁 {name} 拦下的操作', { name: v })
  if (kind === 'plugin') return t('插件操作 {name}', { name: v })
  if (kind === 'workflow') return t('启动工作流')
  if (kind === 'cherry-pick') return t('Cherry-pick 到目标')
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
