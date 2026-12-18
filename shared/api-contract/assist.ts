/**
 * 「AI 帮我写」和「AI 修复」的接口契约（写法见 ./define.ts；服务端 /assist/*、/ai-fix）：
 * 起一次生成马上返回作业，再查进度、插话、停掉；在项目对话里做的生成由服务端拼第一句话、解析最后一条回复。
 */
import { z } from 'zod'
import { AssistInput, type AssistJob, type Proposal } from '../assist.ts'
import { FixInput, type FixStart } from '../fix.ts'
import { endpoint, shaped } from './define.ts'

const Job = shaped<AssistJob>(
  z.looseObject({ id: z.string(), kind: z.string(), status: z.enum(['running', 'done', 'failed']), text: z.string() }),
)
/** 在项目对话里做的生成：用哪个 CLI、模型这些由对话定，不在这里传 */
const InChat = AssistInput.omit({ cli: true, model: true, effort: true, askUser: true, targetId: true })

export const assistContract = {
  start: endpoint({ method: 'POST', path: '/assist', body: AssistInput, res: Job }),
  job: endpoint({ method: 'GET', path: '/assist/:id', res: Job }),
  prompt: endpoint({ method: 'POST', path: '/assist/prompt', body: InChat, res: z.object({ prompt: z.string() }) }),
  /** 把对话最后一条回复解析成推荐；格式不对时给出 error */
  resolve: endpoint({
    method: 'POST',
    path: '/assist/resolve',
    body: InChat.extend({ text: z.string() }),
    res: shaped<{ proposal?: Proposal; error?: string }>(z.looseObject({ error: z.string().optional() })),
  }),
  stop: endpoint({ method: 'POST', path: '/assist/:id/stop', body: z.object({}), res: Job }),
  /** 执行中插话：ok 为 false 时 CLI 收不下，页面排到下一轮；at 是插进去时已有几条消息 */
  steer: endpoint({
    method: 'POST',
    path: '/assist/:id/steer',
    body: z.object({ text: z.string() }),
    res: z.looseObject({ ok: z.boolean(), at: z.number() }),
  }),
  /** AI 修复：返回在聊天里新建对话用的标题、CLI、模型和第一句话 */
  fix: endpoint({
    method: 'POST',
    path: '/ai-fix',
    body: FixInput.partial().extend({ title: z.string() }),
    res: shaped<FixStart>(z.looseObject({ title: z.string(), cli: z.string(), prompt: z.string() })),
  }),
}
