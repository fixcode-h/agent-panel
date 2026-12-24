import { z } from 'zod'

/**
 * 一项能力怎么挂到面板外的 Agent（ADR 0113）：自带技能写在技能目录（shared/skills/catalog.ts 的 mount），
 * 插件写在清单的 mount。不写就是不对外：挂载页不列
 */
export const MountMeta = z.object({
  /** 分类 id（./categories.ts），不认识的归「我的」 */
  category: z.string().default(''),
  /** 第一次挂载就勾上 */
  recommend: z.boolean().default(false),
  /** 这个 Agent 自带了这种能力（CLI 定义的 builtinCaps）就不默认勾，例如出图 */
  unlessNative: z.string().optional(),
  /** 离了它就不能用的工具组 id（同一个插件的 mount.tools[].id）：勾它一起勾，取消工具它也跟着取消 */
  requires: z.array(z.string()).max(10).default([]),
  /** 挂载页上给人看的一句话（中文原文，英文写在插件的 locales/en.json） */
  desc: z.string().default(''),
})
export type MountMeta = z.infer<typeof MountMeta>
export type MountMetaInput = z.input<typeof MountMeta>

/** 一组工具（一起勾） */
export const MountToolGroup = MountMeta.extend({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
  label: z.string().min(1),
  /**
   * 工具从哪来：
   * external 插件自己带主机，面板没开也能用（server/mcp-library/external.ts 登记的那个，例如 GPT 生图）；
   * entry 经面板的对外入口（ADR 0114，server/external/）：要开着面板，工具自己写了 external 才放得出去
   */
  via: z.enum(['external', 'entry']),
  /** 有哪些工具：给人看，entry 的也按它放行。插件动作写动作名（table.list），对外的名字把点换成下划线 */
  tools: z.array(z.string()).max(60).default([]),
})
export type MountToolGroup = z.infer<typeof MountToolGroup>

/** 外面的 Agent 做这一类事时：直接做、先问用户、不许 */
export const PermLevel = z.enum(['allow', 'ask', 'deny'])
export type PermLevel = z.infer<typeof PermLevel>

/**
 * 「外面能做什么」的一行（ADR 0114）：工具按 external.perm 归到某一行，用户在挂载页改每一行怎么处理。
 * 防误操作用的，不是安全边界：外面的 Agent 和用户是同一个系统账号
 */
export const MountPerm = z.object({
  /** 全名是 <插件 id 或 panel>.<id>，工具里写的不带前缀 */
  id: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
  /** 中文原文，英文写插件的 locales/en.json */
  label: z.string().min(1),
  desc: z.string().default(''),
  default: PermLevel,
  /** 哪几组工具用得到（mount.tools[].id）：一组都没勾时这一行不显示 */
  groups: z.array(z.string()).min(1).max(20),
})
export type MountPerm = z.infer<typeof MountPerm>

/** 插件清单的 mount 字段（旧面板不认，直接忽略，所以不升插件接口版本） */
export const PluginMount = z.object({
  skills: z.record(z.string(), MountMeta).default({}),
  tools: z.array(MountToolGroup).max(20).default([]),
  perms: z.array(MountPerm).max(20).default([]),
})
export type PluginMount = z.infer<typeof PluginMount>
