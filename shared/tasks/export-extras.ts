/**
 * 导出包里排查用的附带信息的字段（内容由 server/tasks/export-extras.ts 填）：运行环境、各对话的日志末尾、
 * 导出时还没跑完的操作。都是可选的，导入时不用。从 ./export.ts 拆出来（那个文件到行数上限了）
 */
import { z } from 'zod'

export const ExportExtras = {
  /** 导出这台机器的运行环境：系统和用到的 CLI 的版本（排查「只有这个版本才这样」用）；导入时不用 */
  env: z.object({ os: z.string().default(''), clis: z.record(z.string(), z.string()).default({}) }).optional(),
  /**
   * 各对话的日志末尾（server/tasks/log.ts 记的关键操作：收到消息、CLI 启动和退出、停止、放行……）：
   * 对话记录里看不出面板当时在等什么时靠它。task 为空是父对话，其余是 children 里的 id；导入时不用
   */
  logs: z.array(z.object({ task: z.string().default(''), title: z.string().default(''), text: z.string() })).optional(),
  /**
   * 导出那一刻还没跑完的工具调用（命令、子任务……）：对话停在哪一步、等了多久一眼能看到，不用翻消息找 running。
   * task 为空是父对话；forMs 是到导出时已经跑了多久（开始时间没记的没有）；导入时不用
   */
  pending: z
    .array(
      z.object({
        task: z.string().default(''),
        kind: z.string().default(''),
        label: z.string().default(''),
        forMs: z.number().optional(),
      }),
    )
    .optional(),
}
