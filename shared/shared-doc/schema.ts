/** 给面板外 Agent 读的 AGENTS.md 的设置和页面状态（ADR 0108），存在数据目录 config/shared-doc.json */
import { z } from 'zod'

/** 正文上限，和项目说明的 DOC_MAX 同一个数；不从 ../docs.ts 引：它带着整份 CLI 定义，契约探查（e2e 17）只用 Node 直接跑这份文件 */
const DOC_MAX = 512 * 1024

export const SharedDocConfig = z.object({
  /** 通用约定的正文；没写过（undefined）时用内置的默认值，内置更新会跟着变 */
  body: z.string().max(DOC_MAX).optional(),
  /**
   * 旧挂法的技能目录里不列的技能名。页面不再改它：迁移 0026 把它换成了每个 Agent 的勾选（config/mount-picks.json），
   * 留着是给还没换成新挂法的那份 shared/AGENTS.md 用
   */
  skillsOff: z.array(z.string()).default([]),
})
export type SharedDocConfig = z.infer<typeof SharedDocConfig>

/** 保存：body 传 null 表示恢复默认 */
export const SharedDocSave = z.object({
  body: z.string().max(DOC_MAX).nullable().optional(),
})
export type SharedDocSave = z.infer<typeof SharedDocSave>

export interface SharedDocSkill {
  name: string
  /** 来源：面板自带、插件带的、用户自己的全局技能 */
  source: 'builtin' | 'plugin' | 'mine'
  /** 什么时候用 */
  when: string
  /** SKILL.md 的完整路径 */
  path: string
  /** 列进了索引 */
  listed: boolean
  /** 列不了的原因：依赖插件的工具，或正文里直接写了面板的工具（还没拆出面板补充） */
  blocked?: 'needs-tools' | 'enhanced'
}

export interface SharedDocState {
  /** 生成的文件在哪（/ 分隔） */
  path: string
  /** 现在用的通用约定正文 */
  body: string
  /** 内置的默认值 */
  template: string
  /** 用户改过正文 */
  custom: boolean
  skills: SharedDocSkill[]
  /** 生成的整份文件 */
  content: string
}
