import { z } from 'zod'
import { StageReportVersion } from '../flow/stage-report.ts'

/**
 * 方案子对话（create_conversation 的 kind: "design"，ADR 0095）：一个子对话从出方案做到写进文档，
 * 中间停两次等用户确认。普通对话没有 task.child.design。
 * - plan：出方案并压测，交的报告是决策（用户勾选、标注退回），可以多轮
 * - draft：文档定稿，交的报告是每份文件的完整正文，files 列要写的文件
 * - write：定稿确认了，按定稿原样写文件，写完 submit_merge
 */
export const DesignStage = z.enum(['plan', 'draft', 'write'])
export type DesignStage = z.infer<typeof DesignStage>

export const TaskDesign = z.object({
  stage: DesignStage.default('plan'),
  /** 方案阶段交的各版报告（审阅弹窗按它切版本、对比上一版） */
  plan: z.array(StageReportVersion).default([]),
  /** 文档定稿阶段交的各版报告 */
  draft: z.array(StageReportVersion).default([]),
  /** 最新一版定稿要写的文件（相对项目根）：确认后只许写这些 */
  files: z.array(z.string()).default([]),
})
export type TaskDesign = z.infer<typeof TaskDesign>

/**
 * 用户在方案审阅弹窗上的决定（POST /tasks/:id/design）：确认（可能改了决策）或带着标注、意见退回。
 * 意见会包进交给子对话的话再作为消息发过去（消息上限 20000），所以这里留出前后那几句的余量
 */
export const DesignDecision = z.object({
  allow: z.boolean(),
  answer: z.string().max(18000).default(''),
  picks: z.record(z.string(), z.string()).optional(),
})
export type DesignDecision = z.infer<typeof DesignDecision>
