/**
 * 挂载的账本 config/agent-mounts.json（ADR 0113）：往 Agent 的配置里写的每一处都记一笔，卸下时按账撤，只删自己写的。
 * 清理脚本 unmount.mjs 也照它撤，字段改了那边一起改
 */
import { z } from 'zod'

const Json = z.unknown()
const Made = z.array(z.array(z.string())).default([])
/** 原来就有、但是空的上级（path 为空是整个文件）里面的原文：撤完又空了照原样写回去，才能逐字相同 */
const Blank = z.array(z.object({ path: z.array(z.string()), text: z.string() })).default([])

export const MountWrite = z.discriminatedUnion('kind', [
  /** 全局说明里的标记块（./block.ts） */
  z.object({
    kind: z.literal('doc'),
    file: z.string(),
    hash: z.string(),
    style: z.enum(['import', 'pointer']),
    pad: z.number().int().min(0).optional(),
  }),
  /** JSON 文件里的一个键：path 是键路径，value 是写进去的值；made 是一起新建出来的上级键（空了就删） */
  z.object({
    kind: z.literal('json-key'),
    file: z.string(),
    path: z.array(z.string()).min(1),
    value: Json,
    made: Made,
    blank: Blank,
  }),
  /** JSON 文件里某个数组的一项 */
  z.object({
    kind: z.literal('json-item'),
    file: z.string(),
    path: z.array(z.string()).min(1),
    value: Json,
    made: Made,
    blank: Blank,
  }),
  /** TOML 文件里的一张表（连同子表）：text 是写进去的原文，pad 是前面补的换行数 */
  z.object({
    kind: z.literal('toml-table'),
    file: z.string(),
    table: z.string(),
    text: z.string(),
    pad: z.number().int().min(0).default(0),
  }),
  /**
   * TOML 文件里追加的一段数组表（自动保护的钩子，ADR 0115）：table 是数组的名字（hooks.PreToolUse），一个事件一笔；
   * text 是写进去的原文，撤的时候按原文找，找不到算被改过；pad 是前面补的换行数。
   * trust 是用户信任以后 CLI 自己记在同一个文件的哪张表、键怎么写，撤的时候一起删，不用看 CLI 定义（清理脚本也照它）：
   * keys 里的文件和事件已经填好，只剩 {group} {hook} 按撤的那一刻排第几个填，文件在链接后面时有两种写法；
   * had 是面板写之前就有那张表，撤空了也留着
   */
  z.object({
    kind: z.literal('toml-items'),
    file: z.string(),
    table: z.string(),
    text: z.string(),
    pad: z.number().int().min(0).default(0),
    trust: z.object({ table: z.string(), keys: z.array(z.string()), had: z.boolean().optional() }).optional(),
  }),
  /** 指到挂载目录的链接；建不了链接时是复制的一份（mode = copy） */
  z.object({ kind: z.literal('link'), file: z.string(), target: z.string(), mode: z.enum(['link', 'copy']) }),
])
export type MountWrite = z.infer<typeof MountWrite>

export const AgentMount = z.object({
  /** native 新挂法（技能、工具都指过去）；doc 只有一段文字指路（没有 mount 字段的 CLI，和还没换过来的旧挂载） */
  via: z.enum(['native', 'doc']),
  at: z.string(),
  writes: z.array(MountWrite),
  /** 面板新建出来的文件和目录（目录以 / 结尾）：撤完以后空了就删掉 */
  created: z.array(z.string()).default([]),
  /** 给这个 Agent 发的凭据：条目 id → 接入方 id（GPT 生图）。取消勾选、卸下时作废 */
  clients: z.record(z.string(), z.string()).default({}),
  /** 已经卸过，writes 里剩下的是用户改过、没敢动的几处：不再往里补写，等用户确认后撤完 */
  leaving: z.boolean().optional(),
})
export type AgentMount = z.infer<typeof AgentMount>

export const MountLedger = z.object({ version: z.literal(2), agents: z.record(z.string(), AgentMount).default({}) })
export type MountLedger = z.infer<typeof MountLedger>
