/** panel_job（ADR 0114）：别的工具返回了编号时用它接着等、取消、列出来。定义在这里，执行由 ./call.ts 按名字接住，直接查任务箱 */
import type { ExtTool } from './sources/source.ts'

export const PANEL_JOB = 'panel_job'

export const JOB_ACTIONS = ['wait', 'cancel', 'list'] as const
export type JobAction = (typeof JOB_ACTIONS)[number]

/** 清单里跟着别的工具一起列（./catalog.ts），不归哪个工具组 */
export function panelJobTool(): ExtTool {
  return {
    name: PANEL_JOB,
    // 只看自己会话的作业：不归哪一行权限，也不用认项目
    perms: () => [],
    needsProject: false,
    what: () => '接着等面板里还没做完的调用',
    tool: {
      name: PANEL_JOB,
      description: [
        '接着等面板里还没做完的调用。别的工具 45 秒内没做完会先返回一个编号（例如 x_3f9a），用它等到结果；结果和原来那个工具直接返回的一样。',
        '- wait（默认）：最多再等 45 秒，还没完就再调一次。',
        '- cancel：用户不要了时叫它停。',
        '- list：列出这个会话里还在做的，和做完了还没取结果的。结果留 24 小时，可以重复取。',
      ].join('\n'),
      guide: {
        title: '接着等结果',
        summary: '等面板里还没做完的调用，或者取消、列出来',
        useWhen: '别的工具返回了编号，要接着等它的结果；和面板的连接断过，要看上一次调用做完没有（action=list）',
        avoidWhen: '返回里没有编号时不用调。不要为了等结果把原来的工具再调一遍，那会重做一次',
      },
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', description: '返回里给的编号；wait 不写时，只有一个在做的就等它' },
          action: { type: 'string', enum: [...JOB_ACTIONS], description: '默认 wait' },
        },
      },
      readOnly: true,
      call: () => Promise.reject(new Error(`${PANEL_JOB} 由对外入口直接执行`)),
    },
  }
}
