/**
 * 一次问答的小活：不进对话、不用工具，给一段提示词、要一段文字回来（设计稿 4 期）。
 * 走供应商时由面板直接调接口（./protocol.ts 拼请求、server/oneshot 发），不用起一个 CLI；
 * 用账号登录、没有密钥的照旧走 CLI。加一种小活只在这里登记，用量统计、上限、超时都按这张表来，不单独加设置
 */
import { t } from '../i18n.ts'

export interface OneshotSpec {
  /** 用量页上的名字 */
  label: string
  /** 整个请求最多多久（毫秒）；0 是不限，由用户点停止 */
  timeoutMs: number
  /** 最多输出多少 token：会思考的模型把思考也算在里面，给小了只剩思考、没有正文。实际还要和模型目录里的上限取小 */
  maxOutput: number
  /** 不用想的活：能关思考的厂家就关掉，又快又省（厂家怎么关见 shared/cli/api-vendors.ts 的 noThink） */
  noThink?: boolean
}

// 模块状态：常量，加载后不改
export const ONESHOT_JOBS = {
  title: { label: t('起标题'), timeoutMs: 2 * 60_000, maxOutput: 4_096, noThink: true },
  experience: { label: t('提炼项目经验'), timeoutMs: 3 * 60_000, maxOutput: 16_384 },
  /** 从以前的对话里找用户纠正过 Agent 的地方（shared/knowledge/history）：一个对话一次，最后合并一次 */
  history: { label: t('从以前的对话里找'), timeoutMs: 3 * 60_000, maxOutput: 16_384, noThink: true },
  processes: { label: t('进程清理建议'), timeoutMs: 2 * 60_000, maxOutput: 8_192 },
  summary: { label: t('工作总结'), timeoutMs: 10 * 60_000, maxOutput: 32_768 },
  /** 只有不用读项目的那几种（创建角色、工作流）；分析项目、初始化项目要读代码，照旧走 CLI */
  assist: { label: t('AI 创建'), timeoutMs: 0, maxOutput: 32_768 },
  /** 项目的说明文件要读代码核对，走 CLI；全局说明和项目无关，能直连就直连 */
  docs: { label: t('优化说明文件'), timeoutMs: 10 * 60_000, maxOutput: 32_768 },
  /** UI 设计插件：项目提示词、从设计里总结风格；要看原画的那一步读文件，走 CLI */
  design: { label: t('UI 设计小活'), timeoutMs: 5 * 60_000, maxOutput: 32_768 },
} as const satisfies Record<string, OneshotSpec>

export type OneshotJob = keyof typeof ONESHOT_JOBS
export const ONESHOT_JOB_IDS = Object.keys(ONESHOT_JOBS) as OneshotJob[]
export const isOneshotJob = (x: string): x is OneshotJob => Object.hasOwn(ONESHOT_JOBS, x)
