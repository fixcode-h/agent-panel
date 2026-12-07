/**
 * 工作总结的写法和界面选项（设置 → 工作总结，存在 settings.summary）：
 * 报告正文怎么拼、提炼完怎么挑、复制成什么。默认值是用户 2026-12-07 看过效果图后定的（关键代码跟在条目里、
 * 提炼后默认全选、空的计划节不写）；每一项都能在设置里改回老样子。
 *
 * 纯 zod，没有别的依赖：settings-schema 引它，不会绕回 summary 的其他模块
 */
import { z } from 'zod'

export const SUMMARY_CODE_PLACES = ['inline', 'appendix'] as const
export const SUMMARY_COPY_FORMATS = ['text', 'md'] as const

export const SummaryLayout = z.object({
  /** 关键代码跟在每条下面，还是统一放到报告最后的附录（ADR 0065 的老样子） */
  codePlace: z.enum(SUMMARY_CODE_PLACES).catch('inline').default('inline'),
  /** 需求也带关键代码；关掉只有问题带（ADR 0056 的老样子） */
  needCode: z.boolean().catch(true).default(true),
  /** 需求先写一两句整体思路 */
  approach: z.boolean().catch(true).default(true),
  /** 跨天的条目按天写进展（周报里最常见） */
  progress: z.boolean().catch(true).default(true),
  /** 明天计划 / 下周计划没内容时也留一个标题 */
  keepPlan: z.boolean().catch(false).default(false),
  /** 提炼完默认全部勾选；关掉回到一条条点「采纳」 */
  selectAll: z.boolean().catch(true).default(true),
  /** 同一需求 / 同一单子的条目自动合成一条 */
  autoMerge: z.boolean().catch(true).default(true),
  /** 报告页「复制」默认复制成什么 */
  copyFormat: z.enum(SUMMARY_COPY_FORMATS).catch('text').default('text'),
  /** 复制时带上关键代码 */
  copyCode: z.boolean().catch(true).default(true),
  /** 卡片上的关键代码超过几行折起来；0 = 不折 */
  codeFold: z.number().int().min(0).max(200).catch(12).default(12),
})
export type SummaryLayout = z.infer<typeof SummaryLayout>

/** 没传设置时（老调用方、演示数据）按默认值拼 */
export const DEFAULT_SUMMARY_LAYOUT: SummaryLayout = SummaryLayout.parse({})
