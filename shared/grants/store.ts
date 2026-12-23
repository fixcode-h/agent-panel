/**
 * 对话里记下的授权（task.grants）：授权卡上勾了「本对话不再询问」的规则、推送授权的回答、开子对话时从父对话带来的规则。
 * 读写只走这里（重构设计 2026-12-18 第 4.1 节）：以前是 task.allowRules（字符串数组）、task.remotePush、task.remotePushAt
 * 三个字段各存各的，五处代码各自 includes 再展开；规则没有时间，撤回消息时撤不掉（推送有时间、单独处理）。
 * 现在每条都带时间和来源：撤回、分叉、子对话继承、撤销都是对这一张表的操作
 */
import { ruleParts } from '../allow-rules.ts'
import type { GrantRule, Task } from '../schema.ts'

type GrantTask = Partial<Pick<Task, 'grants'>>

/** 推送授权的规则键：整个对话算一类，回答允许、拒绝都记（拒绝的带 denied） */
export const PUSH_RULE = 'push:remote'

const list = (task: GrantTask): GrantRule[] => task.grants?.rules ?? []

/** 这个对话里放行着的规则键（不含记成拒绝的） */
export const grantRules = (task: GrantTask): string[] => list(task).flatMap((g) => (g.denied ? [] : [g.rule]))

/** 记下的那一条（放行的或拒绝的） */
export const grantOf = (task: GrantTask, rule: string): GrantRule | undefined => list(task).find((g) => g.rule === rule)

/**
 * 目录规则（`file:src/`）里的目录：反斜杠换成 /，消掉 `.` 和 `..`（`src/../../x/` 不能混进 `src/`）；
 * 带盘符的是 Windows 路径，不分大小写。不是目录规则返回空
 */
function ruleDir(rule: string): string {
  if (!/^file:.*[\\/]$/.test(rule)) return ''
  const out: string[] = []
  for (const x of rule.slice(5).split(/[\\/]/)) {
    if (x === '..' && out.length && !/^(\.\.)?$/.test(out.at(-1)!)) out.pop()
    else if (x !== '.') out.push(x)
  }
  const dir = out.join('/')
  return /^[a-z]:\//i.test(dir) ? dir.toLowerCase() : dir
}

/**
 * 这条规则放行着：文件按目录算、含子目录（放行过 `src/`，改 `src/components/` 里的不再问；`src2/` 不算），其余要一模一样。
 * 串联的键有几段（\n 连的），每一段都放行过才算
 */
export function grantAllowed(task: GrantTask, rule: string | undefined): boolean {
  if (!rule) return false
  const have = new Set(grantRules(task))
  const dirs = [...have].map(ruleDir).filter((d) => d.endsWith('/'))
  const parts = ruleParts(rule)
  return parts.length > 0 && parts.every((p) => have.has(p) || dirs.some((d) => ruleDir(p).startsWith(d)))
}

/** 记一条（串联命令按段各记一条）；已经有的换成这次的回答和时间 */
export function addGrant(
  task: Pick<Task, 'grants'>,
  rule: string,
  o: { from?: GrantRule['from']; denied?: boolean; at?: string } = {},
) {
  const at = o.at ?? new Date().toISOString()
  const parts = ruleParts(rule)
  if (!parts.length) return
  const rest = list(task).filter((g) => !parts.includes(g.rule))
  task.grants = {
    rules: [
      ...rest,
      ...parts.map((p): GrantRule => ({
        rule: p,
        at,
        ...(o.from ? { from: o.from } : {}),
        ...(o.denied ? { denied: true } : {}),
      })),
    ],
  }
}

/** 撤销一条（串联命令的键按段撤） */
export function removeGrant(task: Pick<Task, 'grants'>, rule: string) {
  const parts = new Set(ruleParts(rule))
  task.grants = { rules: list(task).filter((g) => !parts.has(g.rule)) }
}

/**
 * 撤回到 cutAt（被撤掉的第一条消息的时间）之后剩下的授权：在被撤掉的那段对话里点的去掉，之前点的保留。
 * 没记时间的（迁移来的旧规则）当成在撤回点之后：偏保守，下一轮重新问一次。从父对话带来的不算这段对话里点的，保留
 */
export const grantsBefore = (task: GrantTask, cutAt: string): Task['grants'] => ({
  rules: list(task).filter((g) => g.from === 'parent' || (!!g.at && g.at < cutAt)),
})

/**
 * 开子对话时带过去的授权（用户 2026-12-18：子对话继承父对话放行过的规则）：父对话当时放行着的规则复制一份、标成 from parent，
 * 子对话里能看到、能单独撤。推送授权不带（子对话不碰远端），记成拒绝的也不带
 */
export const inheritedGrants = (parent: GrantTask, at = new Date().toISOString()): Task['grants'] => ({
  rules: list(parent)
    .filter((g) => !g.denied && g.rule !== PUSH_RULE)
    .map((g) => ({ rule: g.rule, at, from: 'parent' as const })),
})

/** 这个对话里用户对推送的回答 */
export function pushAnswer(task: GrantTask): 'allowed' | 'denied' | undefined {
  const g = grantOf(task, PUSH_RULE)
  return g ? (g.denied ? 'denied' : 'allowed') : undefined
}
