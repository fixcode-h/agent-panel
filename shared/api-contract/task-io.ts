/**
 * 对话的导入导出、转成附件、改目录里的文件、撤回，以及诊断报告的确认和收尾的接口契约（写法见 ./define.ts）。
 * 读对话各方面情况的在 ./task-views.ts，对对话做操作的在 ./task-actions.ts
 */
import { z } from 'zod'
import type { DiagnosisDecision } from '../bug/diagnosis.ts'
import { FixApplyInput, type FixApplyResult } from '../diagnosis.ts'
import { Attachment, type Task } from '../schema.ts'
import type { TaskExport } from '../tasks/export.ts'
import { endpoint, shaped } from './define.ts'
import { TaskShape } from './tasks.ts'

/** 返回里的对话：运行时只查界面必读的那几项，类型给完整的 Task */
const TaskRes = shaped<Task>(TaskShape)
/** 交给子对话的话：页面拿到后再作为消息发给它 */
const Handoff = z.object({ task: TaskRes, message: z.string() })
const Conflicts = z.object({
  ok: z.literal(false),
  conflicts: z.array(z.object({ path: z.string(), reason: z.string() })),
})

export const taskIoContract = {
  /** 导入别人导出的任务（连同包里的子对话），只读；projectId 为空放进聊天。返回父任务在前 */
  import: endpoint({
    method: 'POST',
    path: '/tasks/import',
    body: z.object({ projectId: z.string(), bundle: z.unknown() }),
    res: shaped<Task[]>(z.array(TaskShape)),
  }),
  /** 导出任务连同它分出的子对话；超过体积上限时 400。查询参数 app：导出它的面板版本 */
  export: endpoint({
    method: 'GET',
    path: '/tasks/:id/export',
    res: shaped<{ bundle: TaskExport; bytes: number }>(
      z.looseObject({ bundle: z.looseObject({ format: z.string(), version: z.number() }), bytes: z.number() }),
    ),
  }),
  /** 引入会话：把任务的对话整理成一份附件 */
  transcript: endpoint({ method: 'POST', path: '/tasks/:id/transcript', body: z.object({}), res: Attachment }),
  /** 文件弹窗里保存：只能写任务目录里已有的文件；mtime 对不上（别处改过）时 409 */
  writeFile: endpoint({
    method: 'PUT',
    path: '/tasks/:id/file',
    body: z.object({ path: z.string(), content: z.string(), mtime: z.string().optional() }),
    res: z.object({ path: z.string(), size: z.number(), untracked: z.string().optional() }),
  }),
  /** 排查结论的「应用这 N 处修改」：逐条按原文替换，每条给出结果 */
  applyFixes: endpoint({
    method: 'POST',
    path: '/tasks/:id/apply-fixes',
    body: FixApplyInput,
    res: shaped<{ dir: string; results: FixApplyResult[] }>(
      z.looseObject({ dir: z.string(), results: z.array(z.looseObject({})) }),
    ),
  }),
  /** 撤回到某条消息；files 时连同那几轮改的文件一起撤，撤不干净时 ok 为 false、什么都没动 */
  rewind: endpoint({
    method: 'POST',
    path: '/tasks/:id/rewind',
    body: z.object({ messageId: z.string(), files: z.boolean() }),
    res: z.union([
      z.object({
        ok: z.literal(true),
        task: TaskRes,
        text: z.string(),
        attachments: z.array(Attachment),
        // 连文件一起撤时：没有留底没动的、P4 那边没跟上的原因、还要先 resolve 的（和 task-actions.ts 的 UndoRest 一样）
        left: z.array(z.string()).optional(),
        note: z.string().optional(),
        resolve: z.array(z.string()).optional(),
      }),
      Conflicts,
    ]),
  }),
  /** 诊断报告（ADR 0045）：确认方案、带着标注退回或取消；它正在回复时 queued 为真，这一轮结束后执行 */
  decideDiagnosis: endpoint({
    method: 'POST',
    path: '/tasks/:id/diagnosis/:version',
    body: shaped<DiagnosisDecision>(z.looseObject({ approve: z.boolean() })),
    res: Handoff.extend({ queued: z.boolean().optional() }),
  }),
  /** 「让它按对话更新报告」 */
  syncDiagnosis: endpoint({ method: 'POST', path: '/tasks/:id/diagnosis-sync', body: z.object({}), res: Handoff }),
  /** 点「取消修复」前只读地查出代码里的临时日志、这个对话新建的文件 */
  cleanupPreview: endpoint({
    method: 'GET',
    path: '/tasks/:id/diagnosis-cleanup',
    res: z.object({
      found: z.array(z.object({ file: z.string(), line: z.number(), text: z.string() })),
      created: z.array(z.string()),
      isolated: z.boolean(),
    }),
  }),
  /** 临时日志没删干净：retry 让它再删一次，finish 不再删、直接关闭报告 */
  cleanupAction: endpoint({
    method: 'POST',
    path: '/tasks/:id/diagnosis-cleanup',
    body: z.object({ action: z.enum(['retry', 'finish']) }),
    res: Handoff,
  }),
}
