/**
 * 派子任务：spawn_agents / stop_subtask（Orchestra.canSpawn）；等结果在 ./wait-results.ts。
 * 子任务不能再派子任务，Chat 模式不派子任务（canSpawn 为 false）
 */
import type { HelperSpec } from '../../shared/engine/host.ts'
import {
  agentField,
  batchField,
  briefOf,
  paramsField,
  resumeField,
  reviewField,
  routeField,
  routeOf,
  SPAWN_TOP_FIELDS,
  stepField,
  tasksField,
  tierField,
} from '../orch-fields.ts'
import { reply, str, text, type PanelTool } from './types.ts'

export const SPAWN_TOOLS: PanelTool[] = [
  {
    name: 'spawn_agents',
    when: (o) => o.canSpawn,
    def: (o) => ({
      name: 'spawn_agents',
      title: '派出子任务',
      description: o.autoReturn
        ? '派子任务并行处理互不相关的几件事（收集资料、查代码、核实结论、出计划），马上返回它们的 id。派完就可以结束这一轮回复：对话会停下等它们全部做完，结果自动交回给你接着做，不用轮询。子任务不能再派子任务、不能启动工作流或子对话。只拆真正能同时做的事，小事自己做更快。'
        : '派子任务并行处理互不相关的几块工作（收集资料、查代码、核实结论、出计划），马上返回它们的 id，不等它们做完；之后用 wait_results 等结果，节点结束前没取的结果也会并进你的输出。子任务不能再派子任务。只拆真正能同时做、不会改同一个文件的事，小事自己做更快。',
      inputSchema: {
        type: 'object',
        properties: {
          tasks: tasksField(o),
          // 整批的默认值：只派一个任务时可以直接写在顶层。只读 tasks[i] 的话，模型把 resume 写在顶层时
          // 会被静默丢掉，复看的评审退回默认「子任务」角色 + 新会话（提示词也跟着换了一套）
          agent: batchField(agentField(o)),
          tier: batchField(tierField()),
          resume: resumeField(true),
          params: batchField(paramsField()),
          review: batchField(reviewField()),
          // 和 create_conversation / run_background 一样：这批子任务全部结束、结果交回时，
          // 计划里这一步标完成；失败或被终止退回进行中并写清原因
          ...(o.plans ? { step: stepField('这批子任务') } : {}),
          ...(o.coordinator ? { route: routeField() } : {}),
        },
        required: ['tasks'],
      },
    }),
    call: (o, a) => {
      // 顶层写了不认得的字段就报错，不静默丢掉：调用方以为生效了，实际没派成想派的那样
      const unknown = Object.keys(a && typeof a === 'object' ? a : {}).filter((k) => !SPAWN_TOP_FIELDS.includes(k))
      if (unknown.length)
        return text(
          `spawn_agents 不认得顶层字段${unknown.map((k) => `「${k}」`).join('、')}：每个子任务写进 tasks 的每一项；整批共用的 agent、tier、params、review 可以直接写在顶层，只派一个任务时 resume 也可以`,
          true,
        )
      const tasks: any[] = (Array.isArray(a?.tasks) ? a.tasks : []).filter((x: unknown) => x && typeof x === 'object')
      // 只写顶层 agent + review、没写 tasks：模型派评审时常这样写（2026-12-11 实跑导出），交接单已经说清要评审什么，
      // 照它补一个评审任务，不退回让它白费一轮
      const lone = briefOf(a?.review)
      if (!tasks.length && lone?.goal)
        tasks.push({ title: `评审：${lone.goal.split('\n')[0].slice(0, 40)}`, instructions: '按交接单评审这次改动。' })
      // 写了但不是字符串（数字、数组、对象）不能当成「没写」：会被顶层默认值顶掉，
      // 调用方以为写了 agent / tier / resume，实际一个都没生效
      const notString = (v: unknown) => v !== undefined && v !== null && typeof v !== 'string'
      const wrongType: string[] = ['agent', 'tier', 'resume'].filter((k) => notString(a?.[k])).map((k) => `顶层 ${k}`)
      tasks.forEach((x, i) => {
        for (const k of ['agent', 'tier', 'resume']) if (notString(x[k])) wrongType.push(`tasks[${i}].${k}`)
      })
      if (wrongType.length) return text(`spawn_agents 的 ${wrongType.join('、')} 要写字符串`, true)
      // params 要是对象：写成字符串（'{"task":"清理用例"}'）时静默丢掉，派出去的就是默认那套做法
      const notObject = (v: unknown) => v !== undefined && v !== null && (typeof v !== 'object' || Array.isArray(v))
      const badParams = [a?.params, ...tasks.map((x) => x.params)].some(notObject)
      if (badParams) return text('spawn_agents 的 params 要写对象，例如 {"task": "清理用例"}', true)
      // 顶层 resume 是一批共用的一份：一个会话只能接着跑一轮，配多个任务就说不清谁接它
      const topResume = str(a?.resume) || undefined
      if (topResume && tasks.length > 1)
        return text('顶层 resume 只能配一个子任务：一次派多个时把 resume 写进对应那一项', true)
      // 默认值：任务里写了以任务里的为准（没写才落到顶层），都不写交给引擎（角色沿用原任务、档位跟发起节点）
      const batch = { agent: str(a?.agent) || undefined, tier: str(a?.tier) || undefined, resume: topResume }
      const list: HelperSpec[] = tasks.map((x) => ({
        title: str(x.title),
        instructions: str(x.instructions),
        agent: str(x.agent) || batch.agent,
        tier: str(x.tier) || batch.tier,
        resume: str(x.resume) || batch.resume,
        params: x.params ?? a?.params ?? undefined,
        // 顶层 review 是整批共用的交接单：模型常照着顶层 agent、tier 的写法把它也写在顶层，拒掉只会白费一轮
        review: briefOf(x.review) ?? briefOf(a?.review),
      }))
      // 点名的计划步骤由面板在子任务全部结束后收口（见 engine.ts 的 settleHelperWaits）
      const stepId = str(a?.step).trim()
      const r = o.spawn(list, stepId || undefined, { route: routeOf(a?.route) })
      if (r.error) return text(r.error, true)
      // 整批都转交父对话了：本地一个也没派，不能写成「已派出 0 个子任务」
      if (!r.ids.length) return text(r.info || '已交给父对话创建这些子任务')
      const body = o.autoReturn
        ? `已派出 ${r.ids.length} 个子任务：${r.ids.join('、')}\n可以结束这一轮回复了，它们全部做完后结果会自动交回给你。`
        : `已派出 ${r.ids.length} 个子任务：${r.ids.join('、')}\n用 wait_results 等结果。`
      return text([body, r.info].filter(Boolean).join('\n'))
    },
  },
  {
    name: 'stop_subtask',
    when: (o) => o.canSpawn,
    def: () => ({
      name: 'stop_subtask',
      title: '终止子任务',
      description:
        '终止你派出的子任务：方向错了、已经不需要了、卡住不动时用。还在跑的马上结束，还在排队的不再开始，它们按「已终止」交回，不用再等。ids 不写就终止你派出的全部还没结束的子任务。',
      inputSchema: {
        type: 'object',
        properties: {
          ids: {
            type: 'array',
            items: { type: 'string' },
            description: '子任务的 id（spawn_agents 返回的）或标题；不写就是全部还没结束的',
          },
          reason: { type: 'string', description: '为什么终止，一句话' },
        },
        required: ['reason'],
      },
    }),
    call: (o, a) => {
      const ids = Array.isArray(a?.ids) ? a.ids.map(String).filter((x: string) => x.trim()) : []
      const why = str(a?.reason).trim() || '派它的对话决定不再需要'
      return reply(o.stopHelpers(ids, why))
    },
  },
]
