/**
 * Agent 等用户处理的请求（确认、提问）的结构。从 schema.ts 拆出来（那个文件到了行数上限），
 * schema.ts 原样转出，引用的地方不用改
 */
import { z } from 'zod'
import { StageReportVersion } from '../flow/stage-report.ts'

/** CLI 一次提的一个问题（Claude Code 的 AskUserQuestion 一次可以问几个） */
export const AskQuestion = z.object({
  /** 很短的标签，多个问题时显示在页签上 */
  header: z.string().default(''),
  question: z.string(),
  options: z.array(z.object({ label: z.string(), description: z.string().default('') })).default([]),
  multiSelect: z.boolean().default(false),
  /**
   * Agent 推荐第几个选项（从 0 数）、选错了回头改不改得了：「我不在」模式只按这两个字段替用户选（shared/away.ts）。
   * CLI 自带的提问（Claude Code 的 AskUserQuestion）没有这两个字段，旧数据也没有：都当拿不准，照旧等用户
   */
  recommended: z.number().int().min(0).optional(),
  reversible: z.boolean().optional(),
})
export type AskQuestion = z.infer<typeof AskQuestion>

/** Agent 等用户确认的操作（权限不够的命令、改文件）或问题；确认在输入框上方显示，问题换掉输入框 */
export const TaskRequest = z.object({
  id: z.string(),
  step: z.string().default(''),
  agentId: z.string().default(''),
  /** confirm：工作流节点完成后等用户确认结果 */
  kind: z.enum(['command', 'file', 'tool', 'question', 'confirm']),
  /**
   * 面板自己发起的授权（不是 CLI 的权限请求）：push 是 ask_push 的推送授权卡，用户点的「允许 / 拒绝」
   * 由面板记进 task.grants（见 server/exec/panel-requests.ts）；override 是 request_override 的放行卡（ADR 0070），
   * 用户同意后门禁放行一次（server/hooks/overrides.ts）；custom-tool 是自建工具的保存弹窗（ADR 0082，customTool 里是草稿）。
   * 旧数据没有这个字段，照普通请求处理
   */
  purpose: z.enum(['push', 'override', 'custom-tool']).optional(),
  title: z.string(),
  detail: z.string().default(''),
  /** 问题的选项；也可以自己填 */
  options: z.array(z.string()).default([]),
  /** 一次问了几个问题时的每一个（有它时 title、options 是第一个问题的） */
  questions: z.array(AskQuestion).optional(),
  /** 改文件的请求：要改的内容（unified diff 文本），审批卡上按行显示，不用只凭文件名决定 */
  diff: z.string().optional(),
  /** 「一直允许这类」的规则键（shared/allow-rules.ts）；没有就不能一直允许 */
  rule: z.string().optional(),
  /**
   * 「同一个询问」的键（shared/grants/ask-key.ts）：勾着「本对话不再询问」点拒绝时按它记，之后一样的询问直接按拒绝处理。
   * 有 rule（卡上有勾选框）的才带；旧数据没有，拒绝就只管这一次
   */
  ask: z.string().optional(),
  /** 规则给人看的说法：插件确认的规则（plugin:<键>）键是插件起的，按钮和记录用插件给的这句（插件接口 17） */
  ruleLabel: z.string().optional(),
  /** 「允许 / 拒绝」卡片换成这件事自己的说法（例如验收到上限：「按现状通过」「再改一轮」）；不写用默认的 */
  allowLabel: z.string().optional(),
  denyLabel: z.string().optional(),
  /**
   * 节点确认：Agent 用 submit_report 交的各版阶段报告，最后一版没处理过时就是这次要审的。
   * 审阅弹窗按它分区排版、决策画成勾选、能切版本和对比上一版；没交的旧节点只有 detail
   */
  reports: z.array(StageReportVersion).optional(),
  /**
   * 自建工具的保存弹窗（purpose 'custom-tool'）：Agent 交的草稿、和已有工具撞了哪些、最近一次试跑。
   * 用户点保存时 answer 是 JSON：{ scope, replace }；点「让 Agent 再改」是拒绝并带话
   */
  customTool: z
    .object({
      draft: z.record(z.string(), z.unknown()),
      dups: z
        .array(
          z.object({
            id: z.string(),
            name: z.string(),
            scope: z.enum(['project', 'global']),
            version: z.number(),
            why: z.string(),
            sameId: z.boolean(),
            off: z.boolean().optional(),
          }),
        )
        .default([]),
      test: z.object({ ok: z.boolean(), text: z.string(), dryRun: z.boolean().default(false) }).optional(),
      /** 不在项目里时只能存全局 */
      inProject: z.boolean().default(true),
      /** 草稿本身的问题（占位符对不上参数这类）：有的话不能保存 */
      problems: z.array(z.string()).default([]),
    })
    .optional(),
  at: z.string(),
})
export type TaskRequest = z.infer<typeof TaskRequest>

/**
 * 工作流节点在「提问」关着时提的问题（server/exec/flow-ask.ts）：流程不停下等，问题记在对话里画成「待你决定」卡片，
 * 用户随时可以回答，回答交给那个节点（shared/flow/ask.ts）。以前挂成 panel 警告，界面上是「面板出错」、只能点继续执行
 */
export const FlowAsk = z.object({
  questions: z.array(AskQuestion).default([]),
  /** 用户的回答（每个问题一行合起来的那段）：有了就画成已回答 */
  answer: z.string().optional(),
  answeredAt: z.string().optional(),
  /** 运行停下以后才回答的：按选择再做一次走了哪条路（shared/flow/ask-again.ts）；没有是照常交给了节点或整个运行 */
  redo: z.enum(['rerun', 'owner']).optional(),
})
export type FlowAsk = z.infer<typeof FlowAsk>
