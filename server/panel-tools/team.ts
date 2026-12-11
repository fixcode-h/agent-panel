/**
 * 查状态、传话、共享状态：有并行的节点或子任务时才有（Orchestra.team），共享状态只在工作流运行里有
 */
import type { Orchestra } from '../../shared/engine/host.ts'
import { noArgs, reply, str, text, type PanelTool } from './types.ts'
import { waitForResults } from './wait-results.ts'

/** read_messages 上次查到「没有新消息」的时间（按这一轮的 Orchestra 记）：这么久内又来查就是在轮询 */
// 模块状态：缓存，丢了没事
const emptyReads = new WeakMap<Orchestra, number>()
const REPEAT_MS = 120_000

export const GET_STATUS: PanelTool = {
  name: 'get_status',
  when: (o) => o.team,
  def: () => ({
    name: 'get_status',
    title: '查看节点状态',
    description: '查看这次运行里各节点和派出的子 Agent 的状态、结果摘要，按层级缩进。传话、等结果前先用它找节点 id。',
    inputSchema: noArgs(),
  }),
  call: (o) => text(o.status()),
}

// 共享状态只存在于工作流运行的 task.runs 里，对话模式没有：注册了模型每次调都是「没有共享状态」
export const SHARED_STATE: PanelTool[] = [
  {
    name: 'read_state',
    when: (o) => o.sharedState,
    def: () => ({
      name: 'read_state',
      title: '读取共享状态',
      description: '读这次运行里所有节点共享的状态（键、值、版本、谁写的），长时间执行时中途用它同步进展。',
      inputSchema: noArgs(),
    }),
    // 对话模式没有共享状态（没有 task.runs），说明里也不提，免得模型去调一个不存在的工具
    hint: (_o, at) =>
      at === 'helper'
        ? 'read_state / write_state 读写共享状态；'
        : at === 'conv'
          ? 'read_state / write_state 读写本次运行的共享状态，并发节点靠它同步进展；'
          : '',
    call: (o) => text(o.readState()),
  },
  {
    name: 'write_state',
    when: (o) => o.sharedState,
    def: () => ({
      name: 'write_state',
      title: '写入共享状态',
      description:
        '写共享状态的一个键：并发节点都能看到，后写的覆盖先写的。用来同步接口、文件分工、进度和结论，写之前先读一遍别覆盖别人刚写的。' +
        '也用 needs 维护需求原话对照：理解需求的节点把用户原话拆成条（只写 text），之后每个节点做完把涉及的条目标上落地、延期或不做。',
      inputSchema: {
        type: 'object',
        properties: {
          key: { type: 'string', description: '键名，例如 interface、progress、api-changed' },
          value: { type: 'string', description: '值，写清楚别人需要知道的内容' },
          needs: {
            type: 'array',
            description: '需求对照（可以和 key 分开单独写）：新拆一条只写 text；标已有的写 id + state + note',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', description: '已有条目的编号 N1、N2…；新拆的不写' },
                text: { type: 'string', description: '新拆的一条：用户的说法，一句话' },
                state: {
                  type: 'string',
                  enum: ['done', 'deferred', 'dropped'],
                  description: 'done 落地，deferred 延期，dropped 不做',
                },
                note: { type: 'string', description: '落地写在哪（文件、接口、测试）；延期、不做写理由' },
              },
            },
          },
        },
      },
    }),
    call: (o, a) => {
      const key = str(a?.key).trim()
      const needs = a?.needs
      if (!key && needs === undefined) return text('key 不能为空（只更新需求对照时写 needs）', true)
      const out: { ok: boolean; info: string }[] = []
      if (needs !== undefined) out.push(o.trackNeeds?.(needs) ?? { ok: false, info: '这里没有需求对照' })
      if (key) out.push(o.writeState(key, str(a?.value)))
      return text(
        out.map((r) => r.info).join('\n'),
        out.some((r) => !r.ok),
      )
    },
  },
]

/** 传话、看消息：有并行的节点或子任务时才有 */
export const MESSAGES: PanelTool[] = [
  {
    name: 'send_message',
    when: (o) => o.team,
    def: (o) => ({
      name: 'send_message',
      title: '传话',
      description: o.self.endsWith('@main')
        ? '给某个 Agent 发指示：正在执行的会马上收到（或在它下次查看消息时），还没开始的开始时会带上。'
        : '给同时执行的其他 Agent 传话：to 写节点 id 或标题。例如告诉并行节点你改了某个接口，让它别重复改。',
      inputSchema: {
        type: 'object',
        properties: {
          to: {
            type: 'string',
            description: '节点 id 或标题',
          },
          text: { type: 'string' },
        },
        required: ['to', 'text'],
      },
    }),
    call: async (o, a) => {
      const to = str(a?.to).trim()
      const body = str(a?.text).trim()
      if (!to || !body) return text('to 和 text 都要写', true)
      return reply(await o.send(to, body))
    },
  },
  {
    name: 'read_messages',
    when: (o) => o.team,
    waits: true,
    def: () => ({
      name: 'read_messages',
      title: '查看消息',
      description:
        '看别的 Agent 发给你的消息（看过就清掉）。做比较久的事时中途看一下。没有新消息、你又在等结果（子任务、后台命令）时，连着再查会在工具里等到有结果或新消息才返回，不用隔一会儿查一次。',
      inputSchema: noArgs(),
    }),
    call: async (o, _a, signal, ctx) => {
      const list = (got: string[]) => got.map((m) => `- ${m}`).join('\n')
      const got = o.inbox()
      if (got.length) return text(list(got))
      // 刚查过没有、马上又来查：是在等结果时轮询（每查一次都带着整份上下文请求一次）。转成等待，等到结果或新消息一起交回
      const last = emptyReads.get(o) ?? 0
      emptyReads.set(o, Date.now())
      if (Date.now() - last > REPEAT_MS) return text('没有新消息')
      const waited = (await waitForResults(o, [], signal, ctx)).text
      const late = o.inbox()
      return text([late.length ? list(late) : '没有新消息', waited].filter(Boolean).join('\n\n'))
    },
  },
]
